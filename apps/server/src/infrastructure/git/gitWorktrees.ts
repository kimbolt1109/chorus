import { mkdir, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

import { ConflictError, ValidationError } from "@chorus/core";

import type { WorktreeInfo } from "@/domain/git/workspaceGit.js";
import type { DeletedWorktrees } from "@/domain/threads/deletedWorktrees.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { parseWorktreeList } from "@/infrastructure/git-parsing/worktreeParser.js";

import { isRecorded } from "./worktreeTurns.js";

const NOT_A_WORKTREE = /is not a working tree|not a working tree/i;
const HELD_OPEN = /failed to move .*(permission denied|resource busy)/is;
/** A program that is just closing, such as the agent's, lets go within this time. */
const HELD_OPEN_WAIT_MS = 8_000;
const HELD_OPEN_RETRY_MS = 250;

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
  const path = resolve(repoCwd, options.path);
  const args =
    options.existingBranch === true
      ? ["--", path, options.branch]
      : ["-b", options.branch, "--no-track", "--", path, options.baseRef];
  try {
    await git.run(["worktree", "add", ...args], { cwd: repoCwd });
  } catch (error) {
    await clearHalfMade(git, repoCwd, path).catch(() => undefined);
    throw error;
  }
}

/** Git clears away what it could not make, unless it was stopped itself, as when it took too long. */
async function clearHalfMade(git: ToolRunner, repoCwd: string, path: string): Promise<void> {
  const left = await findWorktree(git, repoCwd, path);
  if (left?.halfMade === true) await removeWorktree(git, repoCwd, path);
}

/**
 * Moves the worktree to `aside`, which must not exist yet, and forgets it, so its branch is free. It
 * stays as it was when something in it would be lost or a program keeps it open. What is at `aside`
 * afterwards is a plain folder.
 */
export async function setAsideCleanWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
  aside: string,
): Promise<void> {
  const target = resolve(repoCwd, path);
  // The owner's settings can hide new files and submodules from a plain `git status`.
  const changes = await git.run(
    ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"],
    { cwd: target },
  );
  if (changes.stdout !== "") throw new ConflictError("It has changes that are not committed.");
  await mkdir(dirname(aside), { recursive: true });
  const moved = `${aside}-moved`;
  await moveWorktree(git, repoCwd, target, moved);
  await rename(moved, aside);
  // Git finds nothing there and drops only its record. A prune would also drop those of worktrees
  // on a disk that is not connected now.
  await git.run(["worktree", "remove", "--force", "--", moved], { cwd: repoCwd });
}

/** Git moves the folder in one step or not at all; Windows refuses while a program has it open. */
async function moveWorktree(
  git: ToolRunner,
  repoCwd: string,
  from: string,
  to: string,
): Promise<void> {
  const giveUpAt = Date.now() + HELD_OPEN_WAIT_MS;
  for (;;) {
    try {
      await git.run(["worktree", "move", "--", from, to], { cwd: repoCwd });
      return;
    } catch (error) {
      if (!(error instanceof GitError) || !HELD_OPEN.test(error.stderr)) throw error;
      if (Date.now() >= giveUpAt) throw new ConflictError("A program still has it open.");
    }
    await setTimeout(HELD_OPEN_RETRY_MS);
  }
}

/**
 * Removes the worktree even when it has changes, and forgets only that one: a prune would also forget
 * the owner's worktrees on a disk that is not connected now. What git leaves of it, such as a link or
 * a file in use, is handed to `deleted` when the folder is one of Uriel's own.
 */
export async function removeWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
  deleted?: DeletedWorktrees,
): Promise<void> {
  const target = resolve(repoCwd, path);
  const own = deleted?.owns(target) === true ? deleted : undefined;
  const entry = await findWorktree(git, repoCwd, target);
  const isFree = entry !== undefined && entry.locked !== true;
  const aside = own !== undefined && isFree ? await takeFiles(target, own.freePath()) : null;
  // Once more for one that git still has locked, because it never finished making it.
  const force = entry?.halfMade === true ? ["--force", "--force"] : ["--force"];
  try {
    await git.run(["worktree", "remove", ...force, "--", target], { cwd: repoCwd });
  } catch (error) {
    if (aside !== null) await rename(aside, target);
    if (!(error instanceof GitError)) throw error;
    if (NOT_A_WORKTREE.test(error.stderr)) return;
    // Git forgets a worktree also when it could not delete all of it, but not when it refused to.
    if (own === undefined || (await findWorktree(git, repoCwd, target)) !== undefined) throw error;
  }
  if (aside !== null) void own?.deleteFiles(aside);
  await own?.takeRemains(target);
}

/**
 * Moves the files of a worktree that git is about to remove to `aside`, so that git has only its
 * record to delete: with installed dependencies the files take it minutes, in which no other
 * worktree of the repository could be made. Null when they stay: a program has one open, or git
 * would refuse to remove the folder.
 */
async function takeFiles(path: string, aside: string): Promise<string | null> {
  if (!(await isRecorded(path))) return null;
  await mkdir(dirname(aside), { recursive: true });
  return rename(path, aside).then(
    () => aside,
    () => null,
  );
}

async function findWorktree(
  git: ToolRunner,
  repoCwd: string,
  path: string,
): Promise<WorktreeInfo | undefined> {
  const key = worktreePathKey(path);
  return (await listWorktrees(git, repoCwd)).find((entry) => worktreePathKey(entry.path) === key);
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
