import type { CheckpointOptions } from "@/domain/git/workspaceGit.js";
import { headCommit, repositoryRoot } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { checkpointRef, CHECKPOINT_REF_PREFIX } from "./gitRefs.js";
import { withFilesAtStake } from "./gitRestore.js";
import { snapshotTree } from "./gitSnapshots.js";
import { linkedFoldersIn, linkedFoldersLine } from "./linkedFolders.js";

const CHECKPOINT_IDENTITY = {
  GIT_AUTHOR_NAME: "Chorus",
  GIT_AUTHOR_EMAIL: "chorus@localhost",
  GIT_COMMITTER_NAME: "Chorus",
  GIT_COMMITTER_EMAIL: "chorus@localhost",
};

export async function createCheckpoint(
  git: ToolRunner,
  cwd: string,
  refName: string,
  message: string,
  { beforeRestoring }: CheckpointOptions = {},
): Promise<string> {
  const ref = await checkpointRef(git, cwd, refName);
  const found = await snapshotTree(git, cwd);
  const tree =
    beforeRestoring === undefined
      ? found
      : await withFilesAtStake(git, cwd, found, beforeRestoring);
  const [head, linked] = await Promise.all([
    headCommit(git, cwd),
    repositoryRoot(git, cwd).then((root) => linkedFoldersIn(git, root, found)),
  ]);
  const parents = head === null ? [] : ["-p", head];
  const commit = await git.run(
    ["-c", "commit.gpgsign=false", "commit-tree", tree, ...parents, "-F", "-"],
    {
      cwd,
      env: CHECKPOINT_IDENTITY,
      input: `${message}\n\n${linkedFoldersLine(linked)}\n`,
    },
  );
  const id = commit.stdout.trim();
  await git.run(["update-ref", ref, id], { cwd });
  return id;
}

/** Deletes the checkpoint called `name` and those below it (`name/...`); returns their names. */
export async function deleteCheckpoints(
  git: ToolRunner,
  cwd: string,
  name: string,
): Promise<string[]> {
  const ref = `${CHECKPOINT_REF_PREFIX}${name.replace(/\/$/, "")}`;
  // Git is asked for these alone: a repository can hold thousands of other checkpoints.
  const listed = await git.run(["for-each-ref", "--format=%(refname)", ref], { cwd });
  const refs = listed.stdout
    .split("\n")
    .filter((found) => found === ref || found.startsWith(`${ref}/`));
  await deleteRefs(git, cwd, refs);
  return refs.map((found) => found.slice(CHECKPOINT_REF_PREFIX.length));
}

export async function listCheckpoints(
  git: ToolRunner,
  cwd: string,
): Promise<{ name: string; createdAtMs: number }[]> {
  const listed = await git.run(
    ["for-each-ref", "--format=%(creatordate:unix) %(refname)", CHECKPOINT_REF_PREFIX],
    { cwd },
  );
  return listed.stdout.split("\n").flatMap((line) => {
    const [seconds = "", ref = ""] = line.split(" ");
    if (seconds === "" || !ref.startsWith(CHECKPOINT_REF_PREFIX)) return [];
    const name = ref.slice(CHECKPOINT_REF_PREFIX.length);
    return [{ name, createdAtMs: Number(seconds) * 1000 }];
  });
}

/** Deletes exactly these checkpoints, all of them or, when it throws, none. */
export function dropCheckpoints(
  git: ToolRunner,
  cwd: string,
  names: readonly string[],
): Promise<void> {
  return deleteRefs(
    git,
    cwd,
    names.map((name) => `${CHECKPOINT_REF_PREFIX}${name}`),
  );
}

async function deleteRefs(git: ToolRunner, cwd: string, refs: readonly string[]): Promise<void> {
  if (refs.length === 0) return;
  const transaction = `${refs.map((ref) => `delete ${ref}`).join("\n")}\n`;
  await git.run(["update-ref", "--stdin"], { cwd, input: transaction });
}
