import {
  AppError,
  type ProviderEntry,
  type QuotaWindow,
  type Timer,
  type TimerTrigger,
} from "@chorus/core";

import { formatClockTime, parseClockTimeString, resolveTargetTimestamp } from "./clockTime.js";
import type { TimedMessage } from "./timerModel.js";

/**
 * The contract has no "now" trigger, so a timer sent at once is stored with the shortest delay the
 * contract allows. It is history only: it is never armed.
 */
export const SEND_NOW_TRIGGER: TimerTrigger = { type: "in", delayMs: 1_000 };

export function toIso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

/**
 * When an `at` or `in` trigger fires, by the engine's clock rules: a clock time already past means
 * tomorrow; a delay counts from now.
 */
export function resolveClockTrigger(
  trigger: Extract<TimerTrigger, { type: "at" | "in" }>,
  nowMs: number,
): number {
  if (trigger.type === "in") return nowMs + trigger.delayMs;
  return resolveTargetTimestamp(parseClockTimeString(trigger.time), new Date(nowMs))
    .targetTimestamp;
}

/**
 * When the profile's busiest limit (the window with the highest use) next resets, or null when the
 * provider reports no quota, the busiest window has no reset time, or that time already passed (a
 * stale reading). A tie goes to the window that resets first.
 */
export function limitResetAt(entry: ProviderEntry | null, nowMs: number): number | null {
  let busiest: QuotaWindow | undefined;
  for (const window of entry?.quota?.windows ?? []) {
    if (busiest === undefined || isBusier(window, busiest)) busiest = window;
  }
  if (busiest === undefined || busiest.resetsAt === null) return null;
  const resetAt = Date.parse(busiest.resetsAt);
  return Number.isFinite(resetAt) && resetAt > nowMs ? resetAt : null;
}

function isBusier(candidate: QuotaWindow, current: QuotaWindow): boolean {
  if (candidate.usedPercent !== current.usedPercent) {
    return candidate.usedPercent > current.usedPercent;
  }
  return resetTime(candidate) < resetTime(current);
}

function resetTime(window: QuotaWindow): number {
  const at = window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
}

/** The engine's record of a stored scheduled timer. The timer must have a fire time. */
export function toTimedMessage(timer: Timer): TimedMessage {
  if (timer.fireAt === null) {
    throw new AppError("internal", `timer ${timer.id} has no fire time to arm`);
  }
  const targetTimestamp = Date.parse(timer.fireAt);
  const createdAt = Date.parse(timer.createdAt);
  const target = new Date(targetTimestamp);
  const created = new Date(createdAt);
  return {
    id: timer.id,
    targetTime: formatClockTime(target),
    targetTimestamp,
    message: timer.message,
    terminalHandles: timer.targets,
    status: "scheduled",
    createdAt,
    isTomorrow: target.toDateString() !== created.toDateString(),
    totalDurationMs: Math.max(0, targetTimestamp - createdAt),
  };
}

/**
 * The contract's timer for an engine record. What the engine does not track (the trigger and the
 * creation time as stored) comes from the stored timer when there is one.
 */
export function toTimer(timed: TimedMessage, prior: Timer | null): Timer {
  return {
    id: timed.id,
    message: timed.message,
    targets: [...timed.terminalHandles],
    trigger: prior?.trigger ?? SEND_NOW_TRIGGER,
    state: timed.status,
    fireAt: prior === null ? toIso(timed.targetTimestamp) : prior.fireAt,
    createdAt: prior?.createdAt ?? toIso(timed.createdAt),
    deliveredAt: timed.deliveredAt === undefined ? null : toIso(timed.deliveredAt),
    deliveries: (timed.deliveries ?? []).map((delivery) => ({
      handle: delivery.terminalHandle,
      status: delivery.status,
      error: delivery.error ?? null,
    })),
    error: timed.error ?? null,
  };
}

/** Scheduled timers first, soonest first (no fire time last); then history, newest first. */
export function orderTimers(timers: readonly Timer[]): Timer[] {
  return [...timers].sort((a, b) => {
    const aScheduled = a.state === "scheduled";
    const bScheduled = b.state === "scheduled";
    if (aScheduled !== bScheduled) return aScheduled ? -1 : 1;
    if (aScheduled) {
      const aFire = fireTime(a);
      const bFire = fireTime(b);
      if (aFire !== bFire) return aFire < bFire ? -1 : 1;
      return a.id.localeCompare(b.id);
    }
    const byRecency = recency(b) - recency(a);
    return byRecency !== 0 ? byRecency : b.id.localeCompare(a.id);
  });
}

function fireTime(timer: Timer): number {
  return timer.fireAt === null ? Number.POSITIVE_INFINITY : Date.parse(timer.fireAt);
}

function recency(timer: Timer): number {
  return Date.parse(timer.deliveredAt ?? timer.createdAt);
}
