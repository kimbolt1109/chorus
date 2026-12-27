import type { ModelRef } from "../../provider/models.js";
import type { AccountRoom } from "../accountRoom.js";
import { roomOf, withoutCutoff, type RoutingContext } from "../routing.js";

/** Whether agents can be had, now or once their account is free, and if not, from when. */
export type Reopening =
  | { kind: "open" }
  | {
      kind: "opens";
      /** The account whose reset is waited for. */
      profileId: string;
      /** Milliseconds since 1970. */
      at: number;
      /** Only the run's own cutoff is in the way, so the owner may have the account used anyway. */
      canStartAnyway: boolean;
    }
  /** Nobody can say when, or every account is disabled. */
  | { kind: "unknown" };

/** When the first of `prefs` can serve. */
export function reopening(prefs: readonly ModelRef[], ctx: RoutingContext): Reopening {
  return whenStaffed(prefs, ctx, 1);
}

/** When `needed` sessions could run at once on the accounts of `prefs`. */
export function whenStaffed(
  prefs: readonly ModelRef[],
  ctx: RoutingContext,
  needed: number,
): Reopening {
  const opening = openingFor(prefs, ctx, needed);
  if (opening === null) return { kind: "unknown" };
  const { profileId, at } = opening;
  if (at === null) return { kind: "open" };
  const canStartAnyway = openingFor(prefs, withoutCutoff(ctx), needed)?.at === null;
  return { kind: "opens", profileId, at, canStartAnyway };
}

/** The account that completes the staff, and when; `at` is null when that is now. */
function openingFor(
  prefs: readonly ModelRef[],
  ctx: RoutingContext,
  needed: number,
): { profileId: string; at: number | null } | null {
  const inTurn = sessionTimes(prefs, ctx).toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0));
  return inTurn[needed - 1] ?? null;
}

/** How many sessions the accounts of `prefs` have quota and places for, all of them together. */
export function countPlaces(prefs: readonly ModelRef[], ctx: RoutingContext): number {
  return sessionTimes(prefs, ctx).filter(({ at }) => at === null).length;
}

/**
 * For every session that could run beside the others on an account, up to its session limit: from
 * when one of its preferred models has the quota for that; `at` is null when it has now. The reserve
 * may let one session start and not a second.
 */
function sessionTimes(
  prefs: readonly ModelRef[],
  ctx: RoutingContext,
): Array<{ profileId: string; at: number | null }> {
  return [...new Set(prefs.map(({ profileId }) => profileId))].flatMap((profileId) => {
    const refs = prefs.filter((ref) => ref.profileId === profileId);
    const profile = ctx.profiles.find((entry) => entry.profile.id === profileId)?.profile;
    return Array.from({ length: profile?.maxConcurrentSessions ?? 0 }, (_, beside) =>
      soonest(refs.map((ref) => roomOf(ref, ctx, beside))),
    ).flatMap((at) => (at === undefined ? [] : [{ profileId, at }]));
  });
}

/** When the first of an account's models has quota: null for now, undefined when nobody knows. */
function soonest(rooms: readonly (AccountRoom | null)[]): number | null | undefined {
  if (rooms.some((room) => room?.state === "open")) return null;
  const times = rooms.flatMap((room) =>
    room?.state === "closed" && room.opensAt !== null ? [room.opensAt] : [],
  );
  return times.length === 0 ? undefined : Math.min(...times);
}

/** True when no pref can serve now or later without quota resetting or the user re-enabling it. */
export function allPrefsDepleted(prefs: readonly ModelRef[], ctx: RoutingContext): boolean {
  return reopening(prefs, ctx).kind !== "open";
}
