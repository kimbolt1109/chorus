import type { Failure, TeamRun, TeamTask, TeamTaskStatus } from "@chorus/core";

/** Statuses in which a task needs nothing more from the run. */
export const DONE_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "merged",
  "failed",
  "skipped",
  "cancelled",
]);
const UNSTARTED_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set(["pending", "cancelled"]);

export function runFailure(message: string): Failure {
  return { class: "provider_error", message: message.slice(0, 4096), retryable: true };
}

export function asFailed(run: TeamRun, reason: string): TeamRun {
  return { ...run, status: "failed", failure: runFailure(reason), failedWhile: run.status };
}

/**
 * Whether resuming a failed run starts with planning; otherwise it goes on with its plan.
 * `hasMergedWork` is about the run's branch: a task that a new plan changed is not `merged` any more.
 */
export function needsNewPlan(
  run: TeamRun,
  tasks: readonly TeamTask[],
  hasMergedWork: boolean,
): boolean {
  if (run.plan === null || run.failedWhile === "planning") return true;
  if (!hasMergedWork && tasks.every((task) => DONE_TASK_STATUSES.has(task.status))) return true;
  // An older build did not note it, and a plan nobody began may be one the owner turned down.
  return (
    run.failedWhile === undefined && tasks.every((task) => UNSTARTED_TASK_STATUSES.has(task.status))
  );
}
