import type { ThreadItem, ThreadStatus } from "@chorus/core";

/**
 * Whether there is something to stop. "waiting" counts without a running turn too: an agent in the
 * background can ask for approval after its turn ended. So does an idle chat whose agents go on, as
 * several actions are refused until they are done, and Stop is the only way to end them.
 */
export function canStop(status: ThreadStatus | undefined, agentsAtWork = false): boolean {
  if (status === undefined) return false;
  return agentsAtWork || status === "running" || status === "starting" || status === "waiting";
}

/** The items of agents that ended with their turn, or with their session, say so. */
export function hasAgentsAtWork(items: readonly ThreadItem[] | undefined): boolean {
  return items?.some(({ item }) => item.type === "subagent" && item.status === "running") ?? false;
}
