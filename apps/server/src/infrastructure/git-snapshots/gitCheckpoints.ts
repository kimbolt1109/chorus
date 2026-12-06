import { headCommit } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";

import { checkpointRef, CHECKPOINT_REF_PREFIX } from "./gitRefs.js";
import { snapshotTree } from "./gitSnapshots.js";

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
