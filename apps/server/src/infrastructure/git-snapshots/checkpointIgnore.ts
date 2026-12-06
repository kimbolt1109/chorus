import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

const IGNORE_FILE = ".gitignore";
const WHOLE_TREE = ":/";

/**
 * Files in the working tree that the checkpoint does not have and whose ignore rules would not have
 * kept out. `env` holds the checkpoint's tree as its index. A file the run ignored afterwards still
 * counts as created since, and a file the checkpoint ignored stays even when the run dropped the
 * rule. A directory that is its own repository is never listed.
 */
export async function filesCreatedSince(
  git: ToolRunner,
  root: string,
  env: Record<string, string>,
): Promise<string[]> {
  const listed = await git.run(["ls-files", "--others", "--full-name", "-z", "--", WHOLE_TREE], {
    cwd: root,
    env,
  });
  const files = listed.stdout.split("\0").filter((path) => path !== "" && !path.endsWith("/"));
  if (files.length === 0) return [];
  const ignored = await ignoredByCheckpoint(git, root, env, files);
  return files.filter((path) => !ignored.has(path));
}

/** Evaluates the checkpoint's .gitignore files, written to a scratch folder, plus the repository's own exclude rules. */
async function ignoredByCheckpoint(
  git: ToolRunner,
  root: string,
  env: Record<string, string>,
  files: readonly string[],
): Promise<Set<string>> {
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
    const result = await git.run(["check-ignore", "--no-index", "-z", "--stdin"], {
      cwd: scratch,
      env: { GIT_DIR: gitDir.trim(), GIT_WORK_TREE: scratch },
      input: `${files.join("\0")}\0`,
      okCodes: [0, 1],
    });
    return new Set(result.stdout.split("\0").filter((path) => path !== ""));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
