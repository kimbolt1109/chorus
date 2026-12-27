import {
  compileGroup,
  GroupPolicySchema,
  NEW_USAGE_LIMIT,
  type Group,
  type GroupMember,
  type ModelRef,
  type Strength,
  type TeamOptions,
  type UsageReserve,
} from "@chorus/core";

/** A model that builds, and how hard the work it is trusted with may be. */
export interface TeamBuilder {
  readonly ref: ModelRef;
  readonly strength: Strength;
}

/** The numbers and switches of one run, as the engine's team options name them. */
export interface TeamRules {
  maxParallel: number;
  reviewersPerTask: number;
  maxReviewRounds: number;
  passScore: number;
  usageCutoffPercent: number;
  /** With it, new tasks leave some of each tool to the owner, and the number is for the others. */
  usageReserve?: UsageReserve;
  requirePlanApproval: boolean;
  requireFinalApproval: boolean;
  checkCommand: string | null;
  /** Runs the check command on each task before its review, not only on the combined work. */
  checkBeforeReview: boolean;
}

/** Who works on one run: chosen when the run starts, never saved as a setting. */
export interface TeamSetup {
  lead: ModelRef | null;
  builders: TeamBuilder[];
  reviewers: ModelRef[];
  rules: TeamRules;
}

export const DEFAULT_TEAM_RULES: TeamRules = {
  maxParallel: 3,
  reviewersPerTask: 1,
  maxReviewRounds: 3,
  passScore: 80,
  ...NEW_USAGE_LIMIT,
  requirePlanApproval: true,
  requireFinalApproval: true,
  checkCommand: null,
  checkBeforeReview: true,
};

/** The range each number may take, matching the engine's own limits. */
export const RULE_LIMITS = {
  maxParallel: { min: 1, max: 8 },
  reviewersPerTask: { min: 0, max: 3 },
  maxReviewRounds: { min: 1, max: 5 },
  passScore: { min: 0, max: 100 },
  usageCutoffPercent: { min: 1, max: 100 },
} as const;

const STRENGTH_ORDER: readonly Strength[] = ["heavy", "standard", "light"];

function refKey(ref: ModelRef): string {
  return `${ref.profileId}\u0001${ref.model}\u0001${ref.effort ?? ""}`;
}

function unique(refs: readonly ModelRef[]): ModelRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = refKey(ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function rulesFromOptions(options: TeamOptions): TeamRules {
  return {
    maxParallel: options.maxParallel,
    reviewersPerTask: options.reviewersPerTask,
    maxReviewRounds: options.maxReviewRounds,
    passScore: options.passScore,
    usageCutoffPercent: options.usageCutoffPercent,
    usageReserve: options.usageReserve,
    requirePlanApproval: options.requirePlanApproval,
    requireFinalApproval: options.requireFinalApproval,
    checkCommand: options.checkCommand,
    checkBeforeReview: options.checkBeforeReview ?? true,
  };
}

/**
 * The options a run starts with: the setup compiled the way a saved group always was, so light
 * builders get the easy work first, heavy ones the hardest, and the lead plans and judges.
 * Null until there is a lead and a builder.
 */
export function setupToOptions(setup: TeamSetup): TeamOptions | null {
  if (setup.lead === null || setup.builders.length === 0) return null;
  const { checkCommand, checkBeforeReview, ...policy } = setup.rules;
  const members: GroupMember[] = [
    { id: "lead", ref: setup.lead, seats: ["lead", "judge"], strength: "heavy", lens: null },
    ...setup.builders.map((builder, index): GroupMember => ({
      id: `builder-${index}`,
      ref: builder.ref,
      seats: ["builder"],
      strength: builder.strength,
      lens: null,
    })),
    ...setup.reviewers.map((ref, index): GroupMember => ({
      id: `reviewer-${index}`,
      ref,
      seats: ["reviewer"],
      strength: "standard",
      lens: null,
    })),
  ];
  const group: Group = {
    id: "this-run",
    name: "This run",
    members,
    policy: GroupPolicySchema.parse(policy),
    advancedRouting: null,
  };
  return { ...compileGroup(group), checkCommand, checkBeforeReview };
}

/**
 * The team a run's options describe. Builders are every model in the difficulty lists: light when
 * never trusted with hard work, heavy when kept for the hardest while others are not, else
 * standard. They are listed heavy first, as the strength order cannot say what order they had.
 */
export function setupFromOptions(options: TeamOptions): TeamSetup {
  const { easy, medium, hard, hardest } = options.routing;
  const refs = unique([...easy, ...medium, ...hard, ...hardest]);
  const inHard = new Set(hard.map(refKey));
  const inHardest = new Set(hardest.map(refKey));
  const allHardest = refs.every((ref) => inHardest.has(refKey(ref)));
  const strengthOf = (ref: ModelRef): Strength => {
    if (!inHard.has(refKey(ref))) return "light";
    return inHardest.has(refKey(ref)) && !allHardest ? "heavy" : "standard";
  };
  const builders = STRENGTH_ORDER.flatMap((strength) =>
    refs.filter((ref) => strengthOf(ref) === strength).map((ref) => ({ ref, strength })),
  );
  return {
    lead: options.conductor,
    builders,
    reviewers: unique(options.routing.reviewers),
    rules: rulesFromOptions(options),
  };
}

/** A suggested group as a setup for one run: its lead, its builders and its reviewers. */
export function setupFromGroup(group: Group): TeamSetup {
  const lead = group.members.find((member) => member.seats.includes("lead")) ?? group.members[0];
  const { policy } = group;
  return {
    lead: lead?.ref ?? null,
    builders: group.members
      .filter((member) => member.seats.includes("builder"))
      .map((member) => ({ ref: member.ref, strength: member.strength })),
    reviewers: group.members
      .filter((member) => member.seats.includes("reviewer"))
      .map((member) => member.ref),
    rules: {
      maxParallel: policy.maxParallel,
      reviewersPerTask: policy.reviewersPerTask,
      maxReviewRounds: policy.maxReviewRounds,
      passScore: policy.passScore,
      usageCutoffPercent: policy.usageCutoffPercent,
      usageReserve: policy.usageReserve,
      requirePlanApproval: policy.requirePlanApproval,
      requireFinalApproval: policy.requireFinalApproval,
      checkCommand: null,
      checkBeforeReview: true,
    },
  };
}
