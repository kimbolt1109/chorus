import type { TeamRun, TeamTask, Thread } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger } from "@/lib/logger.js";

import type { TeamPersistence } from "./teamPersistence.js";
import { commitIfDirty, type TeamSessionPool } from "./teamSessionPool.js";

/** Told to whoever goes on with the work of an agent that a usage limit cut off. */
export const OUT_OF_QUOTA = "Its worker's account ran out of quota, so what it left is unfinished";

/** Starts the prompt of an agent that goes on in the session a usage limit cut off. */
export const GO_ON =
  "Your account ran out of quota, so you were cut off. It has quota again. What you had done is in this folder and committed. Go on from where you stopped. This is the task again:";

export interface QuotaStopDeps {
  persistence: Pick<TeamPersistence, "updateTask" | "postSystem">;
  git: WorkspaceGit;
  pool: Pick<TeamSessionPool, "restThread">;
}

/**
 * A task given up for lack of quota. When only a reviewer was missing, a retry finishes that round:
 * after a restart the task stands before the round again, although some have answered it.
 */
export function givenUpForQuota(task: TeamTask): TeamTask {
  const round = task.reviewRound + 1;
  const isAnswered = task.verdicts.some((verdict) => verdict.round === round);
  if (task.status !== "awaiting_review" || !isAnswered) return task;
  return { ...task, reviewRound: round, reviewGap: true };
}

export function sayOutOfQuota(
  persistence: Pick<TeamPersistence, "postSystem">,
  runId: string,
  title: string,
  reason: string,
): void {
  persistence.postSystem(runId, `"${title}" stopped: its account ran out of quota (${reason}).`);
}

export interface CutOffTurn {
  run: TeamRun;
  task: TeamTask;
  thread: Thread;
  reason: string;
  /** Looks after the folder before anybody else can go on in it. */
  onCommitted?: () => Promise<void>;
}

/**
 * Takes a task back from a worker whose account ran out of quota. The work so far is committed, so
 * that whoever goes on finds it; `as` says what becomes of the task. The scheduler then gives it to
 * another account, or has it wait for this one.
 */
export async function putDownForQuota(
  deps: QuotaStopDeps,
  { run, task, thread, reason, onCommitted }: CutOffTurn,
  as: Partial<TeamTask>,
): Promise<void> {
  await deps.pool.restThread(thread.id);
  if (thread.worktree !== null) {
    const { path } = thread.worktree;
    const message = `team(${run.id}): ${task.planned.id} so far, cut off by a usage limit`;
    await commitIfDirty(deps.git, path, message).catch((error: unknown) => {
      // The files stay where they are, and whoever takes the folder over looks after them.
      getLogger("teams.quota").warn("could not commit the work of a cut-off agent", {
        path,
        error,
      });
    });
  }
  await onCommitted?.();
  sayOutOfQuota(deps.persistence, run.id, thread.title, reason);
  deps.persistence.updateTask(run.id, task.id, (current) => ({
    ...current,
    escalation: null,
    ...as,
  }));
}
