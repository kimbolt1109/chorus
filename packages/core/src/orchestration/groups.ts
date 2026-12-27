import { z } from "zod";

import { ModelRefSchema, type ModelRef } from "../provider/models.js";
import type { ProviderEntry } from "../sync/streams.js";
import { RoutingTableSchema, type RoutingTable, type TeamOptions } from "../team/teamModel.js";
import { UsageReserveSchema } from "../team/usageReserve.js";

/** Saved groups of models with seats and policies, shared by Council, Fugu, and Team runs. */

export const SeatSchema = z.enum(["lead", "builder", "reviewer", "judge", "voice"]);
export type Seat = z.infer<typeof SeatSchema>;

export const StrengthSchema = z.enum(["light", "standard", "heavy"]);
export type Strength = z.infer<typeof StrengthSchema>;

export const ReviewIsolationSchema = z.enum(["native_only", "allow_isolated"]);
export type ReviewIsolation = z.infer<typeof ReviewIsolationSchema>;

export const GroupMemberSchema = z.object({
  id: z.string().min(1),
  ref: ModelRefSchema,
  seats: z.array(SeatSchema).min(1),
  strength: StrengthSchema,
  /** Optional one-line stance for councils and debates. */
  lens: z.string().nullable().default(null),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupPolicySchema = z.object({
  maxParallel: z.number().int().min(1).max(8).default(3),
  reviewersPerTask: z.number().int().min(0).max(3).default(1),
  maxReviewRounds: z.number().int().min(1).max(5).default(3),
  passScore: z.number().int().min(0).max(100).default(80),
  usageCutoffPercent: z.number().int().min(1).max(100).default(85),
  /** Only new groups have it: one that is stored without it keeps to its number. */
  usageReserve: UsageReserveSchema.optional().catch(undefined),
  requirePlanApproval: z.boolean().default(true),
  requireFinalApproval: z.boolean().default(true),
  reviewIsolation: ReviewIsolationSchema.default("allow_isolated"),
  budget: z
    .object({
      maxAgentTurns: z.number().int().positive().nullable().default(null),
      maxMinutes: z.number().int().positive().nullable().default(null),
    })
    .default({ maxAgentTurns: null, maxMinutes: null }),
});
export type GroupPolicy = z.infer<typeof GroupPolicySchema>;

export const GroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  members: z.array(GroupMemberSchema).min(1),
  policy: GroupPolicySchema,
  /** When set, used as-is instead of compiling the member list. Keeps legacy routing lossless. */
  advancedRouting: RoutingTableSchema.nullable().default(null),
});
export type Group = z.infer<typeof GroupSchema>;

export interface GroupReadiness {
  readonly canRunTeam: boolean;
  readonly teamReason: string | null;
  readonly canRunCouncil: boolean;
  readonly councilReason: string | null;
  readonly canRunFugu: boolean;
  readonly fuguReason: string | null;
}

function orderByStrength(members: readonly GroupMember[], order: readonly Strength[]): ModelRef[] {
  const result: ModelRef[] = [];
  for (const strength of order) {
    for (const member of members) {
      if (member.strength === strength) result.push(member.ref);
    }
  }
  return result;
}

/** Compiles a user-facing Group into engine TeamOptions per v2 spec section 8.2. */
export function compileGroup(group: Group): TeamOptions {
  const lead = group.members.find((m) => m.seats.includes("lead")) ?? group.members[0];
  if (lead === undefined) {
    throw new Error(`Group "${group.id}" has no members`);
  }

  if (group.advancedRouting !== null) {
    return {
      conductor: lead.ref,
      routing: group.advancedRouting,
      maxParallel: group.policy.maxParallel,
      reviewersPerTask: group.policy.reviewersPerTask,
      maxReviewRounds: group.policy.maxReviewRounds,
      passScore: group.policy.passScore,
      requirePlanApproval: group.policy.requirePlanApproval,
      requireFinalApproval: group.policy.requireFinalApproval,
      checkCommand: null,
      ...usageLimitOf(group.policy),
    };
  }

  const builders = group.members.filter((m) => m.seats.includes("builder"));
  const effectiveBuilders = builders.length > 0 ? builders : [lead];

  const easy = orderByStrength(effectiveBuilders, ["light", "standard", "heavy"]);
  const medium = orderByStrength(effectiveBuilders, ["standard", "heavy", "light"]);
  const hard = orderByStrength(effectiveBuilders, ["heavy", "standard"]);
  const heavyOnly = orderByStrength(effectiveBuilders, ["heavy"]);
  const hardest =
    heavyOnly.length > 0 ? heavyOnly : orderByStrength(effectiveBuilders, ["standard", "light"]);

  const reviewers = group.members.filter((m) => m.seats.includes("reviewer")).map((m) => m.ref);
  const judges = group.members.filter((m) => m.seats.includes("judge")).map((m) => m.ref);

  const routing: RoutingTable = {
    easy: easy.length > 0 ? easy : [lead.ref],
    medium: medium.length > 0 ? medium : [lead.ref],
    hard: hard.length > 0 ? hard : [lead.ref],
    hardest: hardest.length > 0 ? hardest : [lead.ref],
    reviewers: reviewers.length > 0 ? reviewers : [lead.ref],
    judges: judges.length > 0 ? judges : [lead.ref],
  };

  return {
    conductor: lead.ref,
    routing,
    maxParallel: group.policy.maxParallel,
    reviewersPerTask: group.policy.reviewersPerTask,
    maxReviewRounds: group.policy.maxReviewRounds,
    passScore: group.policy.passScore,
    requirePlanApproval: group.policy.requirePlanApproval,
    requireFinalApproval: group.policy.requireFinalApproval,
    checkCommand: null,
    ...usageLimitOf(group.policy),
  };
}

function usageLimitOf({ usageCutoffPercent, usageReserve }: GroupPolicy) {
  return { usageCutoffPercent, ...(usageReserve === undefined ? {} : { usageReserve }) };
}

/** Explains in plain words what modes a group can run given currently available providers. */
export function describeGroup(group: Group, providers: readonly ProviderEntry[]): GroupReadiness {
  const providerById = new Map(providers.map((entry) => [entry.profile.id, entry]));

  const isAvailable = (member: GroupMember): boolean => {
    const entry = providerById.get(member.ref.profileId);
    if (entry === undefined || !entry.profile.enabled) return false;
    if (entry.status !== null && !entry.status.installed) return false;
    if (entry.status !== null && entry.status.signedIn === "no") return false;
    return true;
  };

  const canReview = (member: GroupMember): boolean => {
    if (!isAvailable(member)) return false;
    const entry = providerById.get(member.ref.profileId);
    if (entry === undefined) return false;
    if (group.policy.reviewIsolation === "native_only") {
      return entry.capabilities.permissionModes.includes("plan");
    }
    return true;
  };

  const leads = group.members.filter((m) => m.seats.includes("lead") && isAvailable(m));
  const builders = group.members.filter((m) => m.seats.includes("builder") && isAvailable(m));
  const reviewers = group.members.filter((m) => m.seats.includes("reviewer") && canReview(m));
  const voices = group.members.filter((m) => m.seats.includes("voice") && isAvailable(m));

  let teamReason: string | null = null;
  if (leads.length === 0) {
    teamReason = "Needs an available lead model.";
  } else if (builders.length === 0) {
    teamReason = "Needs at least one available builder model.";
  } else if (group.policy.reviewersPerTask > 0) {
    const hasCrossProviderReviewer = reviewers.some((rev) =>
      builders.some((bld) => bld.ref.profileId !== rev.ref.profileId),
    );
    if (!hasCrossProviderReviewer) {
      teamReason =
        group.policy.reviewIsolation === "native_only"
          ? "Needs a reviewer on a different provider with native Plan mode."
          : "Needs an available reviewer on a different provider than a builder.";
    }
  }

  let councilReason: string | null = null;
  if (leads.length === 0) {
    councilReason = "Needs an available chair (lead) model.";
  } else if (voices.length < 2) {
    councilReason = "Needs at least two available voice models.";
  }

  let fuguReason: string | null = null;
  if (councilReason !== null) {
    fuguReason = councilReason;
  } else if (reviewers.length === 0 && leads.length === 0) {
    fuguReason = "Needs a verifier or chair model.";
  }

  return {
    canRunTeam: teamReason === null,
    teamReason,
    canRunCouncil: councilReason === null,
    councilReason,
    canRunFugu: fuguReason === null,
    fuguReason,
  };
}
