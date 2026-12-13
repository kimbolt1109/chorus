import {
  isReviewCandidate,
  type ModelRef,
  type ProviderEntry,
  type TeamOptions,
  type TeamRun,
} from "@chorus/core";

import { firstModelRef, readyTools } from "@/features/models/modelAvailability";

import { DEFAULT_TEAM_RULES, setupFromOptions, type TeamSetup } from "./teamSetup";
import { reviewContext } from "./teamSetupReadiness";

/**
 * A first team from the tools that are ready: Claude Code leads when it can (the lead needs Plan
 * mode), every ready tool builds, and the first other tool with Plan mode reviews, joined by
 * another when a builder's work would otherwise have no reviewer on a different tool.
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
  const candidates = ordered.flatMap((entry) => {
    if (entry.profile.kind === "replay") return [];
    if (!entry.capabilities.permissionModes.includes("plan")) return [];
    const ref = firstModelRef(entry);
    return ref === null ? [] : [ref];
  });
  const reviewers: ModelRef[] = [];
  const first = candidates.find((ref) => ref.profileId !== lead?.profileId);
  if (first !== undefined) reviewers.push(first);
  const context = reviewContext(providers);
  for (const builder of refs) {
    if (reviewers.some((reviewer) => isReviewCandidate(builder, reviewer, context))) continue;
    const extra = candidates.find(
      (ref) =>
        !reviewers.some((reviewer) => reviewer.profileId === ref.profileId) &&
        isReviewCandidate(builder, ref, context),
    );
    if (extra !== undefined) reviewers.push(extra);
  }
  return {
    lead,
    builders: refs.map((ref) => ({ ref, strength: "standard" as const })),
    reviewers,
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
