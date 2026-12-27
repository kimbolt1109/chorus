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

/**
 * When `needed` sessions could run at once on the accounts of `prefs`. An account counts with its
 * session limit from the moment one of its preferred models has quota.
 */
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
  const accounts = [...new Set(prefs.map(({ profileId }) => profileId))].flatMap((profileId) => {
    const rooms = prefs.filter((ref) => ref.profileId === profileId).map((ref) => roomOf(ref, ctx));
    const at = soonest(rooms);
    const profile = ctx.profiles.find((entry) => entry.profile.id === profileId)?.profile;
    if (profile === undefined || at === undefined) return [];
    return [{ profileId, at, sessions: profile.maxConcurrentSessions }];
  });
  let sessions = 0;
  for (const account of accounts.toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    sessions += account.sessions;
    if (sessions >= needed) return { profileId: account.profileId, at: account.at };
  }
  return null;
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
