import type { QuotaWindow } from "../provider/profiles.js";
import { hasReset } from "../provider/quotaWindows.js";
import { reserveRoom } from "./usageReserve.js";

/** How full a window may get before nothing more starts on its account. */
export interface RoomRules {
  /** Milliseconds since 1970. */
  now: number;
  /** A window at or above this percent is closed. */
  cutoffPercent: number;
  /**
   * With it, the reserve decides about every window it can, and `cutoffPercent` about the others:
   * so many team sessions run on the account.
   */
  reserveBeside?: number;
}

/** A usage limit a turn ran into, which the quota read so far may not show. */
export interface LimitHit {
  profileId: string;
  /** Without one, no model of the account may start. */
  model?: string;
  /** Milliseconds since 1970, or null when the provider did not say when it ends. */
  until: number | null;
}

export type AccountRoom =
  | { state: "open" }
  /** `opensAt`: when the last window in the way opens, or null when that is not known. */
  | { state: "closed"; opensAt: number | null };

/** When the window opens, or null when that is not known; undefined while it is open. */
function closedUntil(window: QuotaWindow, rules: RoomRules): number | null | undefined {
  if (hasReset(window, rules.now)) return undefined;
  const { reserveBeside: sessions } = rules;
  const reserve = sessions === undefined ? null : reserveRoom(window, sessions, rules.now);
  if (reserve !== null) return reserve.state === "open" ? undefined : reserve.opensAt;
  if (window.usedPercent < rules.cutoffPercent) return undefined;
  const opensAt = window.resetsAt === null ? NaN : Date.parse(window.resetsAt);
  return Number.isNaN(opensAt) ? null : opensAt;
}

/** Whether one more turn that counts against these windows may start, and if not, from when. */
export function accountRoom(
  windows: readonly QuotaWindow[],
  limits: readonly (number | null)[],
  rules: RoomRules,
): AccountRoom {
  const times = [
    ...windows.map((window) => closedUntil(window, rules)),
    ...limits.filter((until) => until === null || until > rules.now),
  ].filter((time) => time !== undefined);
  if (times.length === 0) return { state: "open" };
  const known = times.filter((time) => time !== null);
  return { state: "closed", opensAt: known.length < times.length ? null : Math.max(...known) };
}
