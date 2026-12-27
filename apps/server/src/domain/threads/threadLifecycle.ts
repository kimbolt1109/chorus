import type { Preferences, Thread, ThreadStatus } from "@chorus/core";

const MS_PER_DAY = 86_400_000;
/** Mirrors the `autoSettleDays` default Stream 05 writes into the preferences schema. */
const DEFAULT_AUTO_SETTLE_DAYS = 7;

export interface LifecyclePreferences {
  /** Days without an update before an idle thread settles by itself; 0 disables auto-settle. */
  autoSettleDays: number;
  /** Keep threads that already carry a linked pull request instead of settling them. */
  keepThreadsWithPr: boolean;
}

/** True when an event on the thread must bring it back to the active section. */
export function needsWake(thread: Thread): boolean {
  return thread.lifecycle !== "active" || thread.snoozedUntil !== null;
}

/** The same thread, awake again: no snooze is left pending. */
export function awakeThread(thread: Thread, now: string): Thread {
  return { ...thread, lifecycle: "active", snoozedUntil: null, updatedAt: now };
}

/** The owner is done with it: it takes no more memory than it has to. */
export function isPutAway(thread: Thread): boolean {
  return thread.archived || thread.lifecycle === "settled";
}

export function isIdleThreadStatus(status: ThreadStatus): boolean {
  return status === "idle" || status === "stopped";
}

/** A snoozed thread whose wake time has passed (or that was snoozed indefinitely). */
export function isSnoozeDue(thread: Thread, nowMs: number): boolean {
  if (thread.lifecycle !== "snoozed" || thread.snoozedUntil === null) return false;
  const until = Date.parse(thread.snoozedUntil);
  return Number.isFinite(until) && until <= nowMs;
}

/** An idle, unpinned, active thread left untouched for longer than the configured number of days. */
export function shouldAutoSettle(
  thread: Thread,
  preferences: LifecyclePreferences,
  nowMs: number,
): boolean {
  if (thread.lifecycle !== "active" || thread.archived || thread.pinned) return false;
  if (thread.autoSettle === "never") return false;
  if (!isIdleThreadStatus(thread.status)) return false;
  if (preferences.autoSettleDays <= 0) return false;
  if (preferences.keepThreadsWithPr && thread.linkedPr !== null) return false;
  const updatedAt = Date.parse(thread.updatedAt);
  if (!Number.isFinite(updatedAt)) return false;
  return nowMs - updatedAt >= preferences.autoSettleDays * MS_PER_DAY;
}

/**
 * `autoSettleDays` and `keepThreadsWithPr` arrive with the preferences work of Stream 05, so they
 * are read defensively until `PreferencesSchema` declares them; the defaults match the design spec.
 */
export function readLifecyclePreferences(preferences: Preferences): LifecyclePreferences {
  const fields = preferences as unknown as Record<string, unknown>;
  const days = fields["autoSettleDays"];
  const keep = fields["keepThreadsWithPr"];
  return {
    autoSettleDays: typeof days === "number" ? days : DEFAULT_AUTO_SETTLE_DAYS,
    keepThreadsWithPr: typeof keep === "boolean" ? keep : false,
  };
}
