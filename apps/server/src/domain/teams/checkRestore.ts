import { randomUUID } from "node:crypto";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

import { nameFiles } from "./taskFolders.js";
import { pathsChangedSince } from "./teamHandoffs.js";

export interface CheckScope {
  cwd: string;
  /** Checkpoint name prefix, such as `team/<run>/<task>`. */
  scope: string;
  /** Told what was put back and where its copy is. */
  onReplaced: (note: string) => void;
}

/**
 * Runs `work` in `cwd`, then puts the files back as they were before it, so nothing a check writes is
 * ever committed. What the restore removes is first kept in a checkpoint of its own, because someone
 * may have edited a file while the command ran; without that copy nothing is removed.
 */
export async function runAndRestore<T>(
  git: WorkspaceGit,
  input: CheckScope & { work: () => Promise<T>; logger: Logger },
): Promise<T> {
  const { cwd, scope } = input;
  const before = `${scope}/check`;
  await git.createCheckpoint(cwd, before, "before the check");
  try {
    return await input.work();
  } finally {
    try {
      await putBack(git, input);
    } catch (error) {
      input.logger.warn("could not put the worktree back after the check", { cwd, error });
    }
  }
}

/** Whether a check of `scope` began and its files were never put back; `cwd` is any folder there is. */
export function isCheckCutOff(git: WorkspaceGit, cwd: string, scope: string): Promise<boolean> {
  const before = `${scope}/check`;
  return git.isAncestor(cwd, before, before);
}

/**
 * Puts back what a check left in `cwd` when the server died before it could. Nothing to do when no
 * check was cut off there, or when the folder has moved on since: then its files are newer work.
 */
export async function undoInterruptedCheck(git: WorkspaceGit, input: CheckScope): Promise<void> {
  if (await git.isAncestor(input.cwd, "HEAD", `${input.scope}/check`)) await putBack(git, input);
}

async function putBack(git: WorkspaceGit, { cwd, scope, onReplaced }: CheckScope): Promise<void> {
  const before = `${scope}/check`;
  const changed = await pathsChangedSince(git, cwd, before);
  if (changed.length > 0) {
    const name = `${scope}/replaced-${randomUUID().slice(0, 8)}`;
    const copy = await git.createCheckpoint(cwd, name, "changed while the check ran", {
      beforeRestoring: before,
    });
    onReplaced(replacedNote(changed, copy));
  }
  await git.restoreCheckpoint(cwd, before);
  await git.deleteCheckpoints(cwd, before);
}

function replacedNote(files: readonly string[], commit: string): string {
  return `files changed while the check ran (${nameFiles(files)}) and were put back. A copy is in commit ${commit.slice(0, 12)}`;
}
