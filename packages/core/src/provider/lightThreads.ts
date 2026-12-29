import type { Thread } from "../thread/threadModel.js";
import type { ProviderCapabilities } from "./capabilities.js";

export type LightMode = NonNullable<ProviderCapabilities["lightThreads"]>;

/** How a thread can be light; undefined when it cannot, as in a team, where the role decides. */
export function lightModeOf(
  thread: Pick<Thread, "team">,
  capabilities: Pick<ProviderCapabilities, "lightThreads"> | undefined,
): LightMode | undefined {
  return thread.team === null ? capabilities?.lightThreads : undefined;
}

/** From when a switch to or from light counts, to follow what the thread gets. */
export function whenLightCounts({
  hasBackgroundWork,
}: Pick<ProviderCapabilities, "hasBackgroundWork">): string {
  // The switch takes a new session, and the old one is kept while something still runs in it.
  return hasBackgroundWork
    ? "from the next message, or once background work is done"
    : "from the next message";
}

const DESCRIPTIONS: Record<LightMode, string> = {
  // Measured in docs/adr/043: 2 MB and 3% of the first request with 5 skills, 24% with 150.
  keepsProject:
    "Leaves out your own hooks, plugins, skills and MCP servers; the project's stay, except its hooks when you have your own. " +
    "If a hook can stop a tool, all hooks stay, with the plugin that brings it. " +
    "Saves little unless you have many skills or plugins, or start MCP servers with every session.",
  leavesProjectOut:
    "Leaves out hooks, plugins, apps and MCP servers, yours and the project's. If a hook can stop a tool, all hooks stay, with the plugin that brings it. " +
    "Saves the memory and input tokens they take.",
};

/** What a light thread leaves out and what that saves, for the switch that turns it on. */
export function describeLightThread(mode: LightMode): string {
  return DESCRIPTIONS[mode];
}
