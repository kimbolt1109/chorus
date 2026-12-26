import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { ValidationError } from "@chorus/core";

import type { WorktreeInfo } from "@/domain/git/workspaceGit.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parseWorktreeList } from "@/infrastructure/git-parsing/worktreeParser.js";

const NOT_A_WORKTREE = /is not a working tree|not a working tree/i;
/** Git asks its own status before it removes a worktree, and the owner's settings can hide new files there. */
const SHOW_NEW_FILES = ["-c", "status.showUntrackedFiles=normal"];

/**
 * Adds a worktree on a new branch cut from `baseRef`. The branch tracks nothing, even when the base
 * is a remote branch such as origin/main, so a later push cannot land on the base.
 * With `existingBranch`, the worktree checks out that branch where it already is, so a resumed
 * pipeline stage finds the earlier stage commits in the same branch.
 */
export async function createWorktree(
  git: ToolRunner,
  repoCwd: string,
  options: { path: string; branch: string; baseRef: string; existingBranch?: boolean },
): Promise<void> {
  if (
    options.existingBranch !== true &&
    (options.baseRef === "" || options.baseRef.startsWith("-"))
  ) {
    throw new ValidationError(`"${options.baseRef}" is not a valid base ref`);
  }
  const branch = await git.run(["check-ref-format", "--branch", options.branch], {
    cwd: repoCwd,
    okCodes: "any",
  });
  if (branch.code !== 0) {
    throw new ValidationError(`"${options.branch}" is not a valid branch name`);
  }
  if (options.existingBranch === true) {
    await git.run(["worktree", "add", "--", resolve(repoCwd, options.path), options.branch], {
      cwd: repoCwd,
    });
    return;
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

/** Removes the worktree, unless git refuses because something in it would be lost. */
export async function removeCleanWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
): Promise<void> {
  const target = resolve(repoCwd, path);
  try {
    await git.run([...SHOW_NEW_FILES, "worktree", "remove", "--", target], { cwd: repoCwd });
  } catch (error) {
    // Git checks everything before it deletes anything, and `.git` goes with the rest. Without it,
    // git had begun, and what is left is a folder that something still held open.
    if (existsSync(join(target, ".git"))) throw error;
    await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    await git.run(["worktree", "prune"], { cwd: repoCwd });
  }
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

export async function lockWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
  reason: string,
): Promise<void> {
  await git.run(["worktree", "lock", `--reason=${reason}`, "--", resolve(repoCwd, path)], {
    cwd: repoCwd,
  });
}

export async function listWorktrees(git: ToolRunner, repoCwd: string): Promise<WorktreeInfo[]> {
  const result = await git.run(["worktree", "list", "--porcelain", "-z"], { cwd: repoCwd });
  return parseWorktreeList(result.stdout);
}
