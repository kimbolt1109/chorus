import type { TeamRole } from "@chorus/core";

/** True when a team session other than the Conductor's should start lean. */
export function startsLean(role: TeamRole | null | undefined, leanTeamAgents: boolean): boolean {
  return leanTeamAgents && role !== null && role !== undefined && role !== "conductor";
}
