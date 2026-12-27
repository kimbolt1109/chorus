import type { TeamTask } from "./teamModel.js";

const MINUTE_MS = 60_000;
/** A provider's clock may run a little behind ours. */
const AFTER_RESET_MS = MINUTE_MS;
/** A reset that is due, or that a stale reading names, is not asked after more often than this. */
const SHORTEST_WAIT_MS = 5 * MINUTE_MS;

/** So many waits in a row without a turn between them, and the task goes to the owner. */
export const MAX_PARKS = 3;

/** A longer wait counts among the things that need the owner, who may want to do something else. */
export const LONG_PARK_MS = 6 * 60 * MINUTE_MS;

/** When a task that waits for a reset at `opensAt` is looked at again. */
export function wakeTime(opensAt: number, now: number): number {
  return Math.max(opensAt + AFTER_RESET_MS, now + SHORTEST_WAIT_MS);
}

/** Whether the task waits for an account's quota and its time has not come. */
export function isParked(task: Pick<TeamTask, "parked">, now: number): boolean {
  return task.parked !== undefined && Date.parse(task.parked.until) > now;
}

/** Whether the task waits so long that its owner should hear of it like of a task that needs them. */
export function isParkedLong(task: Pick<TeamTask, "parked">, now: number): boolean {
  return isParked(task, now) && Date.parse(task.parked!.until) - now > LONG_PARK_MS;
}
