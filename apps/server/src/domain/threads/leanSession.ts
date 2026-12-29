import { lightModeOf, type ProviderCapabilities, type TeamRole, type Thread } from "@chorus/core";

/** Whether a session does one job for a team, unlike the Conductor and the owner's own threads. */
export function isTeamHelper(role: TeamRole | null | undefined): boolean {
  return role !== null && role !== undefined && role !== "conductor";
}

/** True when a team session other than the Conductor's should start lean. */
export function startsLean(role: TeamRole | null | undefined, leanTeamAgents: boolean): boolean {
  return leanTeamAgents && isTeamHelper(role);
}

/** Whether a thread of the owner's own starts light; how a team's threads start is the team's rule. */
export function startsLight(
  thread: Pick<Thread, "light" | "team">,
  capabilities: Pick<ProviderCapabilities, "lightThreads">,
): boolean {
  return thread.light === true && lightModeOf(thread, capabilities) !== undefined;
}
