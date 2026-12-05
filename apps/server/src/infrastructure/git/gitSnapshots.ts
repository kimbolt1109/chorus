import { randomUUID } from "node:crypto";
import { rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { NotFoundError } from "@chorus/core";

import { GitError } from "./gitError.js";
import { checkpointRef, CHECKPOINT_REF_PREFIX } from "./gitRefs.js";
import { headCommit, repositoryRoot } from "./gitRepository.js";
import type { ToolRunner } from "./gitRunner.js";

const CHECKPOINT_IDENTITY = {
  GIT_AUTHOR_NAME: "Chorus",
  GIT_AUTHOR_EMAIL: "chorus@localhost",
  GIT_COMMITTER_NAME: "Chorus",
  GIT_COMMITTER_EMAIL: "chorus@localhost",
};

/** Runs `use` with GIT_INDEX_FILE pointing at a throwaway index that is deleted afterwards. */
async function withTemporaryIndex<T>(use: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const indexFile = join(tmpdir(), `chorus-index-${randomUUID()}`);
  try {
    return await use({ GIT_INDEX_FILE: indexFile });
  } finally {
    await rm(indexFile, { force: true });
    await rm(`${indexFile}.lock`, { force: true });
  }
}

/** Tree of the whole working tree, untracked files included and ignored ones left out. The real index is not touched. */
export function snapshotTree(git: ToolRunner, cwd: string): Promise<string> {
  return withTemporaryIndex(async (env) => {
    if ((await headCommit(git, cwd)) !== null) await git.run(["read-tree", "HEAD"], { cwd, env });
    await git.run(["add", "-A"], { cwd, env });
    return (await git.run(["write-tree"], { cwd, env })).stdout.trim();
  });
}

export async function createCheckpoint(
  git: ToolRunner,
  cwd: string,
  refName: string,
  message: string,
): Promise<string> {
  const ref = await checkpointRef(git, cwd, refName);
  const tree = await snapshotTree(git, cwd);
  const head = await headCommit(git, cwd);
  const parents = head === null ? [] : ["-p", head];
  const commit = await git.run(
    ["-c", "commit.gpgsign=false", "commit-tree", tree, ...parents, "-m", message],
    { cwd, env: CHECKPOINT_IDENTITY },
  );
  const id = commit.stdout.trim();
  await git.run(["update-ref", ref, id], { cwd });
  return id;
}

export async function restoreCheckpoint(
  git: ToolRunner,
  cwd: string,
  refName: string,
): Promise<void> {
  const ref = await checkpointRef(git, cwd, refName);
  const target = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{tree}`], {
    cwd,
    okCodes: "any",
  });
  if (target.code !== 0) throw new NotFoundError("Checkpoint", refName);
  const root = await repositoryRoot(git, cwd);
  const targetTree = target.stdout.trim();
  const currentTree = await snapshotTree(git, root);
  if (currentTree === targetTree) return;

  const changes = await git.run(
    ["diff-tree", "-r", "-z", "--name-status", "--no-renames", currentTree, targetTree],
    { cwd: root },
  );
  const { remove, restore } = classifyChanges(changes.stdout);
  for (const path of remove) await removeFile(root, path);
  if (restore.length > 0) await writeFiles(git, root, targetTree, restore);
}

/** Deletes every checkpoint whose name starts with `prefix`; returns how many were removed. */
export async function deleteCheckpoints(
  git: ToolRunner,
  cwd: string,
  prefix: string,
): Promise<number> {
  const listed = await git.run(["for-each-ref", "--format=%(refname)", CHECKPOINT_REF_PREFIX], {
    cwd,
  });
  const refs = listed.stdout
    .split("\n")
    .filter((ref) => ref.startsWith(`${CHECKPOINT_REF_PREFIX}${prefix}`));
  if (refs.length === 0) return 0;
  const transaction = `${refs.map((ref) => `delete ${ref}`).join("\n")}\n`;
  await git.run(["update-ref", "--stdin"], { cwd, input: transaction });
  return refs.length;
}

interface TreeChanges {
  /** Present in the working tree but not in the checkpoint. */
  remove: string[];
  /** Present in the checkpoint and missing or different in the working tree. */
  restore: string[];
}

/** Reads `diff-tree --name-status -z <current> <checkpoint>`: D means created since, A means deleted since. */
function classifyChanges(output: string): TreeChanges {
  const changes: TreeChanges = { remove: [], restore: [] };
  const tokens = output.split("\0");
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const status = tokens[index] ?? "";
    const path = tokens[index + 1] ?? "";
    if (status === "D" || status === "T") changes.remove.push(path);
    if (status !== "D") changes.restore.push(path);
  }
  return changes;
}

async function writeFiles(
  git: ToolRunner,
  root: string,
  tree: string,
  paths: string[],
): Promise<void> {
  await withTemporaryIndex(async (env) => {
    await git.run(["read-tree", tree], { cwd: root, env });
    await git.run(["checkout-index", "-f", "-z", "--stdin"], {
      cwd: root,
      env,
      input: `${paths.join("\0")}\0`,
    });
  });
}

async function removeFile(root: string, path: string): Promise<void> {
  const file = join(root, path);
  try {
    await rm(file, { force: true });
    await removeEmptyParents(root, dirname(file));
  } catch (error) {
    throw new GitError(`Could not remove ${path} while restoring`, { cause: error });
  }
}

async function removeEmptyParents(root: string, start: string): Promise<void> {
  for (let dir = start; dir !== root && dir.startsWith(root); dir = dirname(dir)) {
    try {
      await rmdir(dir);
    } catch {
      return;
    }
  }
}
