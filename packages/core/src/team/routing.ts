import type { ProviderCapabilities } from "../provider/capabilities.js";
import type { ModelInfo, ModelRef } from "../provider/models.js";
import type { PermissionMode } from "../provider/permissionModes.js";
import type { ProviderProfile, UsageSnapshot } from "../provider/profiles.js";
import { isSameModelRef } from "./scheduling/modelRefs.js";
import type { RoutingTable } from "./teamModel.js";
import type { PlannedTask } from "./teamPlan.js";

/** Everything the routing decisions read; the server builds it from live state before each call. */
export interface RoutingContext {
  profiles: Array<{
    profile: ProviderProfile;
    capabilities: ProviderCapabilities;
    models?: readonly ModelInfo[];
  }>;
  /** Latest usage per profile id; null or missing means the CLI reports no quota. */
  quota: Record<string, UsageSnapshot | null>;
  /** Sessions Chorus currently has open per profile id. */
  activeSessions: Record<string, number>;
  /** A profile is exhausted when any of its quota windows is at or above this percent. */
  cutoffPercent: number;
  /** The permission mode a session that writes gets in this project; without it none is ruled out. */
  workerMode?: PermissionMode;
  /** Accounts whose provider does not answer. Nothing new starts on them until it does. */
  unreachable?: readonly string[];
}

export type Headroom = "available" | "busy" | "exhausted" | "disabled";

interface PickedReviewer {
  ref: ModelRef;
  independent: true;
}

function findProfile(profileId: string, ctx: RoutingContext): ProviderProfile | undefined {
  return ctx.profiles.find((entry) => entry.profile.id === profileId)?.profile;
}

export function profileHeadroom(
  profileId: string,
  ctx: RoutingContext,
  modelId?: string,
): Headroom {
  const entry = ctx.profiles.find(({ profile }) => profile.id === profileId);
  if (!entry?.profile.enabled) return "disabled";
  const pool = entry.models?.find(({ id }) => id === modelId)?.quotaPool;
  const snapshot = ctx.quota[profileId];
  if (
    snapshot?.windows.some(
      (window) =>
        (pool == null || window.pool === null || window.pool === pool) &&
        window.usedPercent >= ctx.cutoffPercent,
    )
  ) {
    return "exhausted";
  }
  if (ctx.unreachable?.includes(profileId)) return "busy";
  if ((ctx.activeSessions[profileId] ?? 0) >= entry.profile.maxConcurrentSessions) return "busy";
  return "available";
}

/** Whether the profile already runs as many sessions as it allows, whatever its quota. */
export function atSessionLimit(profileId: string, ctx: RoutingContext): boolean {
  const limit = findProfile(profileId, ctx)?.maxConcurrentSessions;
  return limit !== undefined && (ctx.activeSessions[profileId] ?? 0) >= limit;
}

export function withSessionReserved(ctx: RoutingContext, profileId: string): RoutingContext {
  return {
    ...ctx,
    activeSessions: {
      ...ctx.activeSessions,
      [profileId]: (ctx.activeSessions[profileId] ?? 0) + 1,
    },
  };
}

/** First available pref; profiles in `avoidProfileIds` are used only when nothing else is available. */
export function pickAssignee(
  prefs: ModelRef[],
  ctx: RoutingContext,
  avoidProfileIds: string[] = [],
): ModelRef | null {
  const available = prefs.filter(
    (ref) => profileHeadroom(ref.profileId, ctx, ref.model) === "available",
  );
  return available.find((ref) => !avoidProfileIds.includes(ref.profileId)) ?? available[0] ?? null;
}

export function workerPreferences(
  table: RoutingTable,
  task: Pick<PlannedTask, "kind" | "difficulty">,
  preferred: ModelRef | null = null,
): ModelRef[] {
  const prefs = table.byKind?.[task.kind]?.[task.difficulty] ?? table[task.difficulty];
  return preferred === null
    ? prefs
    : [preferred, ...prefs.filter((ref) => !isSameModelRef(ref, preferred))];
}

function providerIdentity(profile: ProviderProfile): string {
  return profile.kind === "acp" ? `acp:${profile.flavor ?? "generic"}` : profile.kind;
}

/** Which provider an account belongs to; an account that is gone stands for itself. */
export function providerIdentityOf(profileId: string, ctx: RoutingContext): string {
  const entry = ctx.profiles.find(({ profile }) => profile.id === profileId);
  return entry === undefined ? profileId : providerIdentity(entry.profile);
}

export function supportsPlan(profileId: string, ctx: RoutingContext): boolean {
  return ctx.profiles.some(
    ({ profile, capabilities }) =>
      profile.id === profileId && capabilities.permissionModes.includes("plan"),
  );
}

/** The mode a task's workers start in: the proposals of a debate are written read-only. */
export function startingMode<Mode extends PermissionMode | undefined>(
  { topology }: Pick<PlannedTask, "topology">,
  workerMode: Mode,
): Mode | "plan" {
  return topology === "debate" ? "plan" : workerMode;
}

/** The agents that can start in `mode`. One that is gone stays: its headroom says that it is. */
export function agentsWithMode(
  refs: ModelRef[],
  mode: PermissionMode | undefined,
  ctx: RoutingContext,
): ModelRef[] {
  if (mode === undefined) return refs;
  return refs.filter(({ profileId }) => {
    const entry = ctx.profiles.find(({ profile }) => profile.id === profileId);
    return entry === undefined || entry.capabilities.permissionModes.includes(mode);
  });
}

/** A real review requires another provider and a CLI that enforces read-only work. */
export function isReviewCandidate(
  worker: ModelRef,
  reviewer: ModelRef,
  ctx: RoutingContext,
): boolean {
  const workerProfile = findProfile(worker.profileId, ctx);
  const reviewerProfile = findProfile(reviewer.profileId, ctx);
  if (workerProfile === undefined || reviewerProfile === undefined) return false;
  return (
    providerIdentity(workerProfile) !== providerIdentity(reviewerProfile) &&
    reviewerProfile.kind !== "replay" &&
    supportsPlan(reviewer.profileId, ctx)
  );
}

/** Selects independently staffed reviewers in preference order and reserves capacity. */
export function pickReviewers(
  worker: ModelRef,
  prefs: ModelRef[],
  count: number,
  ctx: RoutingContext,
): PickedReviewer[] {
  const picked: PickedReviewer[] = [];
  let current = ctx;
  for (const ref of prefs) {
    if (picked.length >= count) break;
    if (!isReviewCandidate(worker, ref, current)) continue;
    if (picked.some((entry) => isSameModelRef(entry.ref, ref))) continue;
    if (profileHeadroom(ref.profileId, current, ref.model) !== "available") continue;
    picked.push({ ref, independent: true });
    current = withSessionReserved(current, ref.profileId);
  }
  return picked;
}
