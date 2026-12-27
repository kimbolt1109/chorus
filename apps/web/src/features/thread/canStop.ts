import type { ThreadStatus } from "@chorus/core";

/**
 * Whether there is something to stop. "waiting" counts without a running turn too: an agent in the
 * background can ask for approval after its turn ended, and Stop is then the only way to end it.
 */
export function canStop(status: ThreadStatus | undefined): boolean {
  return status === "running" || status === "starting" || status === "waiting";
}
