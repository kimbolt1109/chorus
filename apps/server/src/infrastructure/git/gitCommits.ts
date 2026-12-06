import { ConflictError, ValidationError } from "@chorus/core";

import type { MergeResult } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { headCommit } from "@/infrastructure/git-core/gitRepository.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { stageWorkingTree } from "@/infrastructure/git-snapshots/gitSnapshots.js";

/**
 * Stages everything the snapshot and diff show and commits it; a nested repository is left out, so
 * the commit holds what the reviewed diff held. A merge in progress is concluded even when it adds
 * no changes.
 */
export async function commitAll(git: ToolRunner, cwd: string, message: string): Promise<string> {
  await stageWorkingTree(git, cwd);
  if (!(await isMergeInProgress(git, cwd))) {
    const staged = await git.run(["diff", "--cached", "--quiet"], { cwd, okCodes: [0, 1] });
    if (staged.code === 0) throw new ConflictError("There is nothing to commit");
  }
  await git.run(["commit", `--message=${message}`], { cwd });
  return headOrThrow(git, cwd);
}

/** Merges `branch` with a merge commit. Conflicts leave the merge in progress for a resolver. */
export async function mergeBranch(
  git: ToolRunner,
  cwd: string,
  branch: string,
  message: string,
): Promise<MergeResult> {
  if (branch === "" || branch.startsWith("-")) {
    throw new ValidationError(`"${branch}" is not a valid branch to merge`);
  }
  const result = await git.run(
    ["merge", "--no-ff", "--no-edit", `--message=${message}`, "--", branch],
    { cwd, env: { GIT_MERGE_AUTOEDIT: "no" }, okCodes: "any" },
  );
  if (result.code === 0) return { ok: true, commit: await headOrThrow(git, cwd) };
  const conflicts = await conflictedPaths(git, cwd);
  if (conflicts.length > 0) return { ok: false, conflicts };
  throw new GitError("git merge failed", {
    stderr: result.stderr.trim() === "" ? result.stdout : result.stderr,
    exitCode: result.code,
  });
}

export async function abortMerge(git: ToolRunner, cwd: string): Promise<void> {
  await git.run(["merge", "--abort"], { cwd });
}

async function isMergeInProgress(git: ToolRunner, cwd: string): Promise<boolean> {
  const result = await git.run(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
    cwd,
    okCodes: "any",
  });
  return result.code === 0;
}

async function conflictedPaths(git: ToolRunner, cwd: string): Promise<string[]> {
  const result = await git.run(["diff", "--name-only", "--diff-filter=U", "-z"], { cwd });
  return result.stdout.split("\0").filter((path) => path !== "");
}

async function headOrThrow(git: ToolRunner, cwd: string): Promise<string> {
  const head = await headCommit(git, cwd);
  if (head === null) throw new GitError("The repository has no commit after committing");
  return head;
}
