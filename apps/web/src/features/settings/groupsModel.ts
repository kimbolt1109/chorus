import {
  GroupPolicySchema,
  type Group,
  type GroupMember,
  type GroupPolicy,
  type ModelRef,
  type ProviderEntry,
  type Seat,
  type Strength,
} from "@chorus/core";

export const SEATS: readonly Seat[] = ["lead", "builder", "reviewer", "judge", "voice"];
export const SEAT_LABELS: Record<Seat, string> = {
  lead: "Lead",
  builder: "Builder",
  reviewer: "Reviewer",
  judge: "Judge",
  voice: "Voice",
};

/** Strength in the order the picker lists it. */
export const STRENGTHS: readonly Strength[] = ["heavy", "standard", "light"];
export const STRENGTH_LABELS: Record<Strength, string> = {
  heavy: "Heavy",
  standard: "Standard",
  light: "Light",
};

export type PresetKind = "thorough" | "economy";
export const PRESET_LABELS: Record<PresetKind, string> = {
  thorough: "Thorough",
  economy: "Economy",
};

/** A model a member can be built from: one per usable provider, its first listed model. */
export interface ModelChoice {
  readonly ref: ModelRef;
  readonly providerLabel: string;
  readonly modelLabel: string;
}

/** Turns a seat on or off. A member keeps at least one seat. */
export function toggleSeat(member: GroupMember, seat: Seat): GroupMember {
  if (member.seats.includes(seat)) {
    if (member.seats.length === 1) return member;
    return { ...member, seats: member.seats.filter((held) => held !== seat) };
  }
  return { ...member, seats: SEATS.filter((held) => held === seat || member.seats.includes(held)) };
}

/** Why a member cannot take part right now, or null when it can. */
export function memberAvailability(
  member: GroupMember,
  providers: readonly ProviderEntry[],
  cutoffPercent: number,
): string | null {
  const entry = providers.find((candidate) => candidate.profile.id === member.ref.profileId);
  if (entry === undefined) return "Its provider is not set up";
  const label = entry.profile.label;
  if (!entry.profile.enabled) return `${label} is turned off`;
  if (entry.status !== null && !entry.status.installed) return `${label} is not installed`;
  if (entry.status !== null && entry.status.signedIn === "no") return `${label} is not signed in`;
  if (entry.quota?.windows.some((window) => window.usedPercent >= cutoffPercent)) {
    return `${label} is over its ${cutoffPercent}% cutoff`;
  }
  return null;
}

/** The group's rules in plain words, as the Groups page shows them. */
export function groupRulesSentence(policy: GroupPolicy): string {
  const agents = `Up to ${policy.maxParallel} ${policy.maxParallel === 1 ? "agent" : "agents"} at a time`;
  const reviewers = `${policy.reviewersPerTask} ${plural(policy.reviewersPerTask, "reviewer")} per task`;
  const rounds = `up to ${policy.maxReviewRounds} review ${plural(policy.maxReviewRounds, "round")}`;
  const score = `passing score ${policy.passScore}`;
  const cutoff = `Tasks move to another model at ${policy.usageCutoffPercent}% of a limit.`;
  const approvals = approvalSentence(policy);
  return [`${agents}, ${reviewers}, ${rounds}, ${score}.`, cutoff, approvals]
    .filter((part) => part !== "")
    .join(" ");
}

function approvalSentence(policy: GroupPolicy): string {
  if (policy.requirePlanApproval && policy.requireFinalApproval) {
    return "You approve the plan and the result.";
  }
  if (policy.requirePlanApproval) return "You approve the plan.";
  if (policy.requireFinalApproval) return "You approve the result.";
  return "Runs without your approval.";
}

function plural(count: number, noun: string): string {
  return count === 1 ? noun : `${noun}s`;
}

/** One choice per provider that is enabled and not known to be missing or signed out. */
export function availableModelChoices(providers: readonly ProviderEntry[]): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const entry of providers) {
    if (!entry.profile.enabled) continue;
    if (entry.status !== null && (!entry.status.installed || entry.status.signedIn === "no")) {
      continue;
    }
    const model = entry.status?.models[0];
    if (model === undefined) continue;
    const ref: ModelRef =
      model.defaultEffort === undefined
        ? { profileId: entry.profile.id, model: model.id }
        : { profileId: entry.profile.id, model: model.id, effort: model.defaultEffort };
    choices.push({ ref, providerLabel: entry.profile.label, modelLabel: model.label });
  }
  return choices;
}

/** A group built from the usable models: lead, builders, reviewers and voices by position. */
export function presetGroup(
  kind: PresetKind,
  choices: readonly ModelChoice[],
  ids: { groupId: string; memberId(): string },
  name: string,
): Group | null {
  if (choices.length === 0) return null;
  const reviewerCount = kind === "thorough" ? 2 : 1;
  const members = choices.map((choice, index): GroupMember => {
    const seats: Seat[] =
      index === 0
        ? ["lead", "builder", "judge", "voice"]
        : index <= reviewerCount
          ? ["builder", "reviewer", "voice"]
          : ["builder", "voice"];
    const strength: Strength =
      kind === "thorough"
        ? index === 0
          ? "heavy"
          : "standard"
        : index === 0
          ? "standard"
          : "light";
    return {
      id: ids.memberId(),
      ref: choice.ref,
      seats: SEATS.filter((seat) => seats.includes(seat)),
      strength,
      lens: null,
    };
  });
  const policy =
    kind === "thorough"
      ? { maxParallel: 3, reviewersPerTask: 2, maxReviewRounds: 3 }
      : { maxParallel: 2, reviewersPerTask: 1, maxReviewRounds: 2 };
  return {
    id: ids.groupId,
    name,
    members,
    policy: GroupPolicySchema.parse(policy),
    advancedRouting: null,
  };
}

/** A new group from every usable model, with the first one leading. Null when none is usable. */
export function newGroup(
  choices: readonly ModelChoice[],
  ids: { groupId: string; memberId(): string },
  name: string,
): Group | null {
  if (choices.length === 0) return null;
  return {
    id: ids.groupId,
    name,
    members: choices.map((choice, index) => ({
      id: ids.memberId(),
      ref: choice.ref,
      seats: index === 0 ? ["lead", "builder", "judge"] : ["builder", "voice"],
      strength: "standard",
      lens: null,
    })),
    policy: GroupPolicySchema.parse({}),
    advancedRouting: null,
  };
}

/** A copy of a group under a new id and name, with fresh member ids. */
export function duplicateGroup(
  group: Group,
  ids: { groupId: string; memberId(): string },
  name: string,
): Group {
  return {
    ...group,
    id: ids.groupId,
    name,
    members: group.members.map((member) => ({ ...member, id: ids.memberId() })),
  };
}

/** "Balanced", or "Balanced 2" and so on when the name is taken. */
export function uniqueGroupName(groups: readonly Group[], base: string): string {
  const taken = new Set(groups.map((group) => group.name));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base} ${suffix}`)) suffix += 1;
  return `${base} ${suffix}`;
}

export function replaceGroup(groups: readonly Group[], next: Group): Group[] {
  return groups.map((group) => (group.id === next.id ? next : group));
}

export function withoutGroup(groups: readonly Group[], id: string): Group[] {
  return groups.filter((group) => group.id !== id);
}

/** The strength a model has in a group, for the scorecard's Strength column. */
export function strengthFor(group: Group | undefined, ref: { profileId: string; model: string }) {
  return (
    group?.members.find(
      (member) => member.ref.profileId === ref.profileId && member.ref.model === ref.model,
    )?.strength ?? null
  );
}
