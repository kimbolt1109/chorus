import type { ProviderCapabilities } from "../provider/capabilities.js";
import type { ModelRef } from "../provider/models.js";
import type { ProviderProfile, UsageSnapshot } from "../provider/profiles.js";

/** Everything the routing decisions read; the server builds it from live state before each call. */
export interface RoutingContext {
  profiles: Array<{ profile: ProviderProfile; capabilities: ProviderCapabilities }>;
  /** Latest usage per profile id; null or missing means the CLI reports no quota. */
  quota: Record<string, UsageSnapshot | null>;
  /** Sessions Chorus currently has open per profile id. */
  activeSessions: Record<string, number>;
  /** A profile is exhausted when any of its quota windows is at or above this percent. */
  cutoffPercent: number;
}

export type Headroom = "available" | "busy" | "exhausted" | "disabled";

export interface PickedReviewer {
  ref: ModelRef;
  /** False when the reviewer shares the worker's profile, so it is not a second opinion. */
  independent: boolean;
}

function findProfile(profileId: string, ctx: RoutingContext): ProviderProfile | undefined {
  return ctx.profiles.find((entry) => entry.profile.id === profileId)?.profile;
}

export function isSameModelRef(first: ModelRef, second: ModelRef): boolean {
  return first.profileId === second.profileId && first.model === second.model;
}

export function profileHeadroom(profileId: string, ctx: RoutingContext): Headroom {
  const profile = findProfile(profileId, ctx);
  if (!profile || !profile.enabled) return "disabled";
  const snapshot = ctx.quota[profileId];
  if (snapshot?.windows.some((window) => window.usedPercent >= ctx.cutoffPercent)) {
    return "exhausted";
  }
  if ((ctx.activeSessions[profileId] ?? 0) >= profile.maxConcurrentSessions) return "busy";
  return "available";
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

/** True when no pref can serve now or later without quota resetting or the user re-enabling it. */
export function allPrefsDepleted(prefs: ModelRef[], ctx: RoutingContext): boolean {
  return prefs.every((ref) => {
    const headroom = profileHeadroom(ref.profileId, ctx);
    return headroom === "exhausted" || headroom === "disabled";
  });
}

/** First available pref; profiles in `avoidProfileIds` are used only when nothing else is available. */
export function pickAssignee(
  prefs: ModelRef[],
  ctx: RoutingContext,
  avoidProfileIds: string[] = [],
): ModelRef | null {
  const available = prefs.filter((ref) => profileHeadroom(ref.profileId, ctx) === "available");
  return available.find((ref) => !avoidProfileIds.includes(ref.profileId)) ?? available[0] ?? null;
}

type ReviewerTier = 0 | 1 | 2;

function reviewerTier(
  ref: ModelRef,
  worker: ModelRef,
  workerKind: ProviderProfile["kind"] | undefined,
  ctx: RoutingContext,
): ReviewerTier {
  if (ref.profileId === worker.profileId) return 2;
  return findProfile(ref.profileId, ctx)?.kind === workerKind ? 1 : 0;
}

/**
 * Reviewers in order of independence: another provider kind, then another account of the same
 * kind, then another model on the worker's own account. Capacity is reserved as each is picked.
 */
export function pickReviewers(
  worker: ModelRef,
  prefs: ModelRef[],
  count: number,
  ctx: RoutingContext,
): PickedReviewer[] {
  const workerKind = findProfile(worker.profileId, ctx)?.kind;
  const picked: PickedReviewer[] = [];
  let current = ctx;
  while (picked.length < count) {
    let best: { ref: ModelRef; tier: ReviewerTier } | null = null;
    for (const ref of prefs) {
      if (isSameModelRef(ref, worker)) continue;
      if (picked.some((entry) => isSameModelRef(entry.ref, ref))) continue;
      if (profileHeadroom(ref.profileId, current) !== "available") continue;
      const tier = reviewerTier(ref, worker, workerKind, current);
      if (best === null || tier < best.tier) best = { ref, tier };
    }
    if (best === null) break;
    picked.push({ ref: best.ref, independent: best.tier < 2 });
    current = withSessionReserved(current, best.ref.profileId);
  }
  return picked;
}
