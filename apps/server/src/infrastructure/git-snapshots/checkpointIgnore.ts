import { lstat, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { isLink } from "./folderLinks.js";

const IGNORE_FILE = ".gitignore";
const REPOSITORY_MARKER = ".git";
const WHOLE_TREE = ":/";

export interface CreatedSince {
  files: string[];
  /** Links to a folder that has such files; none of the checkpoint's files are behind one. */
  links: string[];
}

/**
 * Files in the working tree that the checkpoint does not have and whose ignore rules would not have
 * kept out. `env` holds the checkpoint's tree as its index. A file the run ignored afterwards still
 * counts as created since, and a file the checkpoint ignored stays even when the run dropped the
 * rule. A directory that is its own repository (one holding a `.git`) is never entered or listed.
 * What is behind a link is not listed one by one.
 *
 * Git lists the working tree with each folder that holds nothing of the checkpoint's collapsed to
 * one entry, so an ignored `node_modules` or `.venv` costs one entry however many files it holds.
 * Only the folders the checkpoint's rules do not ignore are opened, level by level.
 */
export async function filesCreatedSince(
  git: ToolRunner,
  root: string,
  env: Record<string, string>,
): Promise<CreatedSince> {
  const listed = await git.run(
    [
      "ls-files",
      "--others",
      "--directory",
      "--no-empty-directory",
      "--full-name",
      "-z",
      "--",
      WHOLE_TREE,
    ],
    { cwd: root, env },
  );
  let pending = listed.stdout.split("\0").filter((entry) => entry !== "");
  const created: CreatedSince = { files: [], links: [] };
  if (pending.length === 0) return created;
  return withCheckpointRules(git, root, env, async (ignoredAmong) => {
    while (pending.length > 0) {
      const ignored = await ignoredAmong(pending);
      const folders: string[] = [];
      for (const entry of pending) {
        if (ignored.has(entry)) continue;
        (entry.endsWith("/") ? folders : created.files).push(entry);
      }
      pending = [];
      for (const folder of folders) {
        const name = folder.slice(0, -1);
        if (!(await isLink(join(root, name)))) pending.push(...(await entriesIn(root, folder)));
        else if (await showsFiles(root, folder, ignoredAmong)) created.links.push(name);
      }
    }
    return created;
  });
}

/** Whether git would list a file behind the link. One behind it counts as one, so this always ends. */
async function showsFiles(
  root: string,
  link: string,
  ignoredAmong: IgnoredAmong,
): Promise<boolean> {
  // One that leads nowhere has none.
  let pending = await entriesIn(root, link).catch((): string[] => []);
  while (pending.length > 0) {
    const ignored = await ignoredAmong(pending);
    const folders = pending.filter((entry) => !ignored.has(entry));
    pending = [];
    for (const folder of folders) {
      if (!folder.endsWith("/") || (await isLink(join(root, folder.slice(0, -1))))) return true;
      pending.push(...(await entriesIn(root, folder)));
    }
  }
  return false;
}

/** What a folder holds, as paths relative to the root; a subfolder carries a trailing slash. Empty for a repository. */
async function entriesIn(root: string, folder: string): Promise<string[]> {
  const dir = join(root, folder);
  if ((await lstat(join(dir, REPOSITORY_MARKER)).catch(() => null)) !== null) return [];
  const children = await readdir(dir, { withFileTypes: true });
  const names = children.map(async (child) => {
    const isFolder =
      child.isDirectory() || (child.isSymbolicLink() && (await isJunction(join(dir, child.name))));
    return `${folder}${child.name}${isFolder ? "/" : ""}`;
  });
  return Promise.all(names);
}

/** Whether git takes the link for a folder. Node cannot tell a junction from a symbolic link to one. */
async function isJunction(link: string): Promise<boolean> {
  if (process.platform !== "win32") return false;
  return (await stat(link).catch(() => null))?.isFile() !== true;
}

type IgnoredAmong = (paths: readonly string[]) => Promise<Set<string>>;

/**
 * Evaluates the checkpoint's .gitignore files, written to a scratch folder, plus the repository's
 * own exclude rules. Each folder entry is created as an empty directory in `scratch` and queried
 * without its trailing slash so directory-only rules (`node_modules/`) match it while child rules
 * (`dir/*` paired with `!dir/keep`) do not falsely ignore the folder itself.
 */
async function withCheckpointRules<T>(
  git: ToolRunner,
  root: string,
  env: Record<string, string>,
  use: (ignoredAmong: IgnoredAmong) => Promise<T>,
): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "chorus-rules-"));
  try {
    const rules = await git.run(["ls-files", "-z"], { cwd: root, env });
    const ignoreFiles = rules.stdout
      .split("\0")
      .filter((path) => path === IGNORE_FILE || path.endsWith(`/${IGNORE_FILE}`));
    if (ignoreFiles.length > 0) {
      await git.run(
        ["checkout-index", `--prefix=${scratch.replaceAll("\\", "/")}/`, "-z", "--stdin"],
        { cwd: root, env, input: `${ignoreFiles.join("\0")}\0` },
      );
    }
    const gitDir = (await git.run(["rev-parse", "--absolute-git-dir"], { cwd: root })).stdout;
    return await use(async (entries) => {
      const queries = await Promise.all(entries.map((entry) => queryPath(scratch, entry)));
      const result = await git.run(["check-ignore", "--no-index", "-z", "--stdin"], {
        cwd: scratch,
        env: { GIT_DIR: gitDir.trim(), GIT_WORK_TREE: scratch },
        input: `${queries.join("\0")}\0`,
        okCodes: [0, 1],
      });
      const matched = new Set(result.stdout.split("\0").filter((path) => path !== ""));
      return new Set(entries.filter((_, index) => matched.has(queries[index] ?? "")));
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function queryPath(scratch: string, entry: string): Promise<string> {
  if (!entry.endsWith("/")) return entry;
  const dir = entry.slice(0, -1);
  try {
    await mkdir(join(scratch, dir), { recursive: true });
    return dir;
  } catch {
    return entry;
  }
}
