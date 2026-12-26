import type { TeamRole } from "@chorus/core";

/** Whether a session does one job for a team, unlike the Conductor and the owner's own threads. */
export function isTeamHelper(role: TeamRole | null | undefined): boolean {
  return role !== null && role !== undefined && role !== "conductor";
}

/** True when a team session other than the Conductor's should start lean. */
export function startsLean(role: TeamRole | null | undefined, leanTeamAgents: boolean): boolean {
  return leanTeamAgents && isTeamHelper(role);
}
