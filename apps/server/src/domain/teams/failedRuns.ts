import {
  ProviderError,
  ValidationError,
  type Failure,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
} from "@chorus/core";

/** Statuses in which a task needs nothing more from the run. */
export const DONE_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set([
  "merged",
  "failed",
  "skipped",
  "cancelled",
]);
const UNSTARTED_TASK_STATUSES: ReadonlySet<TeamTaskStatus> = new Set(["pending", "cancelled"]);

/** What stopped a run, without the words for it. */
export type FailureCause = Omit<Failure, "message">;

/** The plan, the work or the project is at fault, so the same again would end the same way. */
export const OWN_FAULT: FailureCause = { class: "validation_error", retryable: false };
/** Nothing is known that speaks against a second try. */
export const UNKNOWN_CAUSE: FailureCause = { class: "unknown", retryable: true };

export function causeOf(error: unknown): FailureCause {
  if (error instanceof ProviderError) return error.failure;
  return error instanceof ValidationError ? OWN_FAULT : UNKNOWN_CAUSE;
}

export function runFailure(message: string, cause: FailureCause): Failure {
  return { ...cause, message: message.slice(0, 4096) };
}

export function asFailed(run: TeamRun, reason: string, cause: FailureCause): TeamRun {
  return { ...run, status: "failed", failure: runFailure(reason, cause), failedWhile: run.status };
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
