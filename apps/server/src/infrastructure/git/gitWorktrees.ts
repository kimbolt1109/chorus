import { resolve } from "node:path";

import { ValidationError } from "@chorus/core";

import type { WorktreeInfo } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parseWorktreeList } from "@/infrastructure/git-parsing/worktreeParser.js";

const NOT_A_WORKTREE = /is not a working tree|not a working tree/i;

/**
 * Adds a worktree on a new branch cut from `baseRef`. The branch tracks nothing, even when the base
 * is a remote branch such as origin/main, so a later push cannot land on the base.
 */
export async function createWorktree(
  git: ToolRunner,
  repoCwd: string,
  options: { path: string; branch: string; baseRef: string },
): Promise<void> {
  if (options.baseRef === "" || options.baseRef.startsWith("-")) {
    throw new ValidationError(`"${options.baseRef}" is not a valid base ref`);
  }
  const branch = await git.run(["check-ref-format", "--branch", options.branch], {
    cwd: repoCwd,
    okCodes: "any",
  });
  if (branch.code !== 0) {
    throw new ValidationError(`"${options.branch}" is not a valid branch name`);
  }
  await git.run(
    [
      "worktree",
      "add",
      "-b",
      options.branch,
      "--no-track",
      "--",
      resolve(repoCwd, options.path),
      options.baseRef,
    ],
    { cwd: repoCwd },
  );
}

/** Removes the worktree even when it has changes, then prunes records of worktrees that no longer exist. */
export async function removeWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
): Promise<void> {
  try {
    await git.run(["worktree", "remove", "--force", "--", resolve(repoCwd, path)], {
      cwd: repoCwd,
    });
  } catch (error) {
    if (!(error instanceof GitError) || !NOT_A_WORKTREE.test(error.stderr)) throw error;
  }
  await git.run(["worktree", "prune"], { cwd: repoCwd });
}

export async function listWorktrees(git: ToolRunner, repoCwd: string): Promise<WorktreeInfo[]> {
  const result = await git.run(["worktree", "list", "--porcelain", "-z"], { cwd: repoCwd });
  return parseWorktreeList(result.stdout);
}
