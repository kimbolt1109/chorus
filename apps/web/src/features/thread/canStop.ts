import type { Thread, ThreadItem, ThreadStatus } from "@chorus/core";

/**
 * Whether there is something to stop. "waiting" counts without a running turn too: an agent in the
 * background can ask for approval after its turn ended. So does an idle chat whose agents go on, as
 * several actions are refused until they are done, and Stop is the only way to end them.
 */
export function canStop(status: ThreadStatus | undefined, agentsAtWork = false): boolean {
  if (status === undefined) return false;
  return agentsAtWork || status === "running" || status === "starting" || status === "waiting";
}

/**
 * The server counts what the CLI calls agent work, which includes what no item shows, such as a
 * workflow. Where it does not say, the items do: an agent that ended is not running any more.
 */
export function hasAgentsAtWork(
  thread: Pick<Thread, "agentsAtWork"> | null,
  items: readonly ThreadItem[] | undefined,
): boolean {
  if (thread?.agentsAtWork !== undefined) return thread.agentsAtWork > 0;
  return items?.some(({ item }) => item.type === "subagent" && item.status === "running") ?? false;
}
