import type { ProviderEntry, TeamOptions, TeamRun } from "@chorus/core";

import { firstModelRef, readyTools } from "@/features/models/modelAvailability";

import { DEFAULT_TEAM_RULES, setupFromOptions, type TeamSetup } from "./teamSetup";

/**
 * A first team from the tools that are ready: Claude Code leads when it can (the lead needs Plan
 * mode), every ready tool builds, and the first other tool with Plan mode reviews.
 */
export function defaultTeamSetup(providers: readonly ProviderEntry[]): TeamSetup {
  const ready = readyTools(providers);
  const ordered = [
    ...ready.filter((entry) => entry.profile.kind === "claude"),
    ...ready.filter((entry) => entry.profile.kind !== "claude"),
  ];
  const refs = ordered.flatMap((entry) => {
    const ref = firstModelRef(entry);
    return ref === null ? [] : [ref];
  });
  const leader = ordered.find((entry) => entry.capabilities.permissionModes.includes("plan"));
  const lead = leader === undefined ? null : firstModelRef(leader);
  const reviewer = ordered.find(
    (entry) =>
      entry.profile.id !== lead?.profileId &&
      entry.profile.kind !== "replay" &&
      entry.capabilities.permissionModes.includes("plan"),
  );
  const reviewerRef = reviewer === undefined ? null : firstModelRef(reviewer);
  return {
    lead,
    builders: refs.map((ref) => ({ ref, strength: "standard" as const })),
    reviewers: reviewerRef === null ? [] : [reviewerRef],
    rules: { ...DEFAULT_TEAM_RULES },
  };
}

/** Where a new run starts: the newest run's team, else the saved team defaults, else the ready tools. */
export function initialTeamSetup(input: {
  teamRuns: readonly TeamRun[];
  teamDefaults: TeamOptions | null;
  providers: readonly ProviderEntry[];
}): TeamSetup {
  const newest = [...input.teamRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (newest !== undefined) return setupFromOptions(newest.options);
  if (input.teamDefaults !== null) return setupFromOptions(input.teamDefaults);
  return defaultTeamSetup(input.providers);
}
