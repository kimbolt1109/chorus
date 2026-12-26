import {
  priorAttemptOf,
  type PriorAttempt,
  type Project,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import type { Logger } from "@/lib/logger.js";

import { changedAgentSettings } from "./agentSettings.js";
import { commitIfDirty, describeError } from "./teamSessionPool.js";

export interface FailedWorkDeps {
  git: WorkspaceGit;
  store: Pick<Store, "getThread">;
  logger: Logger;
}

export interface KeptWork {
  prior: PriorAttempt;
  /** A folder whose work could not be committed, typically refused by a hook; it must stay. */
  unsaved: { path: string; error: string } | null;
}

/**
 * What a retry of a failed task starts from. A solo task keeps its branch, with whatever its worker
 * left uncommitted committed to it first. It starts over when that branch could not be merged, when
 * its folder's agent settings changed, and for attempts that compete, which each start clean.
 */
export async function keepFailedWork(
  deps: FailedWorkDeps,
  run: TeamRun,
  project: Project,
  task: TeamTask,
): Promise<KeptWork> {
  const prior = priorAttemptOf(task);
  const startOver = { prior, unsaved: null };
  const { branch } = task;
  const worktree = workerWorktree(deps, task);
  if (task.planned.topology !== "solo" || task.unmergeable || task.freshRetry) return startOver;
  if (branch === null || worktree === null) {
    // The last retry never got a worker into a folder, so what it kept is still what to continue.
    const { branch: keptName, baseRef } = task.priorAttempt ?? {};
    if (keptName === undefined || baseRef === undefined) return startOver;
    return { prior: { ...prior, branch: keptName, baseRef }, unsaved: null };
  }
  const kept = { prior: { ...prior, branch, baseRef: worktree.baseRef }, unsaved: null };
  try {
    const listed = await deps.git.listWorktrees(project.path);
    const key = worktreePathKey(worktree.path);
    // A folder that is no longer this branch's worktree is not one to commit in.
    if (!listed.some((e) => e.branch === branch && worktreePathKey(e.path) === key)) return kept;
    const edited = await changedAgentSettings(deps.git, worktree.path, worktree.baseRef, {
      envFile: true,
    });
    if (edited.length > 0) return startOver;
    await commitIfDirty(
      deps.git,
      worktree.path,
      `team(${run.id}): ${task.planned.id} kept for a retry`,
    );
  } catch (error) {
    deps.logger.warn("could not save the failed attempt's work", { taskId: task.id, error });
    return { ...kept, unsaved: { path: worktree.path, error: describeError(error) } };
  }
  return kept;
}

/**
 * Whether a retry can just ask the reviewers who are missing: the last round lost one, the user
 * added no note, and the work is still the commit the others judged.
 */
export async function canResumeReview(
  deps: FailedWorkDeps,
  task: TeamTask,
  note: string,
): Promise<boolean> {
  if (!task.reviewGap || note !== "" || task.result === null) return false;
  const worktree = workerWorktree(deps, task);
  if (worktree === null || task.reviewedCommit === undefined) return false;
  const head = await deps.git.headCommit(worktree.path).catch(() => null);
  return head === task.reviewedCommit;
}

function workerWorktree(deps: FailedWorkDeps, task: TeamTask) {
  return task.activeThreadId === null
    ? null
    : (deps.store.getThread(task.activeThreadId)?.worktree ?? null);
}
