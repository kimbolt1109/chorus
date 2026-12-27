import { isReviewCandidate, type ProviderEntry, type RoutingContext } from "@chorus/core";

import { modelLabel } from "@/features/council/councilView";
import { modelIssue } from "@/features/models/modelAvailability";
import { describeOpencodeModel } from "@/features/models/modelSelectionDisplay";

import type { TeamSetup } from "./teamSetup";

/** Why the run cannot start, in one sentence; null when it can. */
export function teamSetupBlocker(
  setup: TeamSetup,
  providers: readonly ProviderEntry[],
): string | null {
  if (setup.lead === null) return "Choose a lead.";
  const leadIssue = modelIssue(setup.lead, providers);
  if (leadIssue !== null) return `The lead can't run: ${leadIssue}.`;
  if (setup.builders.length === 0) return "Add at least one builder.";
  const issues = setup.builders.map(({ ref }) => modelIssue(ref, providers));
  if (issues.every((issue) => issue !== null)) return `No builder can run: ${issues[0]}.`;
  return null;
}

/** What the engine's reviewer rule needs to know about the tools, with no quota or sessions. */
export function reviewContext(providers: readonly ProviderEntry[]): RoutingContext {
  return {
    profiles: providers.map(({ profile, capabilities }) => ({ profile, capabilities })),
    quota: {},
    activeSessions: {},
    now: 0,
    cutoffPercent: 100,
  };
}

/**
 * What review cannot do with this team, by the engine's own rule (a reviewer is on another tool
 * and has Plan mode). The run can still start: those tasks then wait for the owner.
 */
export function reviewWarning(
  setup: TeamSetup,
  providers: readonly ProviderEntry[],
): string | null {
  if (setup.rules.reviewersPerTask === 0) return null;
  const reviewers = setup.reviewers.filter((ref) => modelIssue(ref, providers) === null);
  if (reviewers.length === 0) {
    return "Add a reviewer, or set reviewers per task to 0 under More options. Without one, every task waits for you.";
  }
  const context = reviewContext(providers);
  const unchecked = new Set<string>();
  for (const { ref } of setup.builders) {
    if (modelIssue(ref, providers) !== null) continue;
    if (reviewers.some((reviewer) => isReviewCandidate(ref, reviewer, context))) continue;
    const label = providers.find((entry) => entry.profile.id === ref.profileId)?.profile.label;
    unchecked.add(label ?? ref.profileId);
  }
  if (unchecked.size === 0) return null;
  const names = [...unchecked].map((name) => `${name}'s`).join(" or ");
  return `No reviewer can check ${names} work: a reviewer must be on another tool with Plan mode. Those tasks will wait for you.`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${amount === 1 ? noun : `${noun}s`}`;
}

/** The team in a few words, for the home composer's pill. */
export function teamSummary(setup: TeamSetup, providers: readonly ProviderEntry[]): string {
  const { lead } = setup;
  if (lead === null && setup.builders.length === 0) return "No team yet";
  const parts: string[] = [];
  if (lead !== null) {
    const entry = providers.find(({ profile }) => profile.id === lead.profileId);
    const label = describeOpencodeModel(lead, entry)?.label ?? modelLabel(lead, providers);
    parts.push(`Lead ${label}`);
  }
  parts.push(count(setup.builders.length, "builder"));
  if (setup.reviewers.length > 0) parts.push(count(setup.reviewers.length, "reviewer"));
  return parts.join(" · ");
}
