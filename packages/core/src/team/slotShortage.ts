import { nextTeamActions, type SchedulerInput, type TeamAction } from "./scheduler.js";

/** What the scheduler would do now if the run's own limit were the only one. */
function withoutSlotLimit(input: SchedulerInput): TeamAction[] {
  return nextTeamActions({ ...input, slotLimit: input.run.options.maxParallel });
}

/** Sessions that an action opens at once. */
function sessionsOf(action: TeamAction): number {
  switch (action.type) {
    case "start_worker":
      return action.oneAtATime === true && (action.variant?.index ?? 0) > 0 ? 0 : 1;
    case "start_reviews":
    case "seat_reviewers":
      return action.reviewers.length;
    case "start_pipeline_stage":
    case "start_judge":
    case "send_back":
      return 1;
    default:
      return 0;
  }
}

function workersByTask(actions: readonly TeamAction[]): Map<string, number> {
  const workers = new Map<string, number>();
  for (const action of actions) {
    if (action.type !== "start_worker") continue;
    workers.set(action.taskId, (workers.get(action.taskId) ?? 0) + sessionsOf(action));
  }
  return workers;
}

/** Sessions that could open right now if `slotLimit` were not below the run's own limit. */
export function sessionsWanted(input: SchedulerInput): number {
  return withoutSlotLimit(input).reduce((total, action) => total + sessionsOf(action), 0);
}

/**
 * The tasks that `actions` starts with fewer workers side by side than they would get if
 * `slotLimit` were not below the run's own limit.
 */
export function crampedTasks(
  input: SchedulerInput,
  actions: readonly TeamAction[],
): ReadonlySet<string> {
  const started = workersByTask(actions);
  const { maxParallel } = input.run.options;
  if (started.size === 0 || (input.slotLimit ?? maxParallel) >= maxParallel) return new Set();
  const wanted = workersByTask(withoutSlotLimit(input));
  return new Set([...started.keys()].filter((id) => started.get(id)! < (wanted.get(id) ?? 0)));
}
