import { z } from "zod";

import type { QuotaWindow } from "../provider/profiles.js";

/**
 * How a run leaves some of each account to its owner. `auto` asks less of a window the closer its
 * reset is; without it the run's cutoff is one number for all.
 */
export const UsageReserveSchema = z.enum(["auto"]);
export type UsageReserve = z.infer<typeof UsageReserveSchema>;

/** What a new group or run starts with. The number is for work that has begun. */
export const NEW_USAGE_LIMIT = { usageCutoffPercent: 90, usageReserve: "auto" } as const;

interface ReserveLine {
  /** Percent that may be used right before the reset. */
  atReset: number;
  /** Percent kept back for the owner while the whole window is still ahead. */
  forOwner: number;
  /** Percent kept back for each team session that runs on the account. */
  perSession: number;
}

const MINUTE_MS = 60_000;

/** By the length of the window in minutes: a week and five hours. */
const LINES: ReadonlyMap<number, ReserveLine> = new Map([
  [10_080, { atReset: 98, forOwner: 35, perSession: 0.7 }],
  [300, { atReset: 95, forOwner: 20, perSession: 4 }],
]);

/** Below this a window counts as not used, and is never closed. */
const USED_PERCENT = 1;

export type ReserveRoom = { state: "open" } | { state: "closed"; opensAt: number };

/**
 * Whether the reserve lets a new task start in the window beside `sessions` on its account, and if
 * not, from when. Null when no line can be drawn: the reset time is missing, or
 * the window is of another length.
 */
export function reserveRoom(
  window: Pick<QuotaWindow, "usedPercent" | "resetsAt" | "minutes">,
  sessions: number,
  now: number,
): ReserveRoom | null {
  const { usedPercent, minutes = 0 } = window;
  const line = LINES.get(minutes);
  const resetsAt = window.resetsAt === null ? NaN : Date.parse(window.resetsAt);
  if (line === undefined || Number.isNaN(resetsAt)) return null;
  const length = minutes * MINUTE_MS;
  const left = Math.min(1, Math.max(0, (resetsAt - now) / length));
  const atReset = line.atReset - line.perSession * sessions;
  if (usedPercent < Math.max(USED_PERCENT, atReset - line.forOwner * left))
    return { state: "open" };
  const opensWithLeft = Math.max(0, (atReset - usedPercent) / line.forOwner);
  return { state: "closed", opensAt: Math.max(now, resetsAt - opensWithLeft * length) };
}
