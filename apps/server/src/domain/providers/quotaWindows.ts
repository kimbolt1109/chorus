import type { QuotaWindow, UsageSnapshot } from "@chorus/core";

/** How long a quota with no intervening turn can go unread: a read starts a CLI process. */
export const QUOTA_IDLE_READ_MS = 10 * 60_000;
/** A turn settled within this long after a read is covered by that read. */
export const QUOTA_SETTLE_SLACK_MS = 30_000;

export interface QuotaReadFacts {
  /** When the tool's quota was last read (attempted), or null when it never was. */
  lastReadAtMs: number | null;
  /** When a turn on this tool last settled, or null when none has. */
  turnSettledAtMs: number | null;
  /** The stored windows' reset times, in milliseconds. */
  resetsAtMs: readonly number[];
}

/**
 * Whether a quota poll should read this tool now: it was never read, ten idle minutes passed,
 * a turn settled after the last read (beyond the slack that read may already cover), or a
 * window reset since the last read. Starting a CLI process only when a quota can have changed
 * cuts the starts from one a minute to about one in ten minutes while nothing runs.
 */
export function isQuotaReadDue(facts: QuotaReadFacts, nowMs: number): boolean {
  const { lastReadAtMs } = facts;
  if (lastReadAtMs === null) return true;
  if (nowMs - lastReadAtMs >= QUOTA_IDLE_READ_MS) return true;
  if (
    facts.turnSettledAtMs !== null &&
    facts.turnSettledAtMs - lastReadAtMs > QUOTA_SETTLE_SLACK_MS
  ) {
    return true;
  }
  return facts.resetsAtMs.some((reset) => lastReadAtMs < reset && reset <= nowMs);
}

/** Two reset times closer than this are one reset time: a tool's own clock jitters by milliseconds. */
const RESET_DRIFT_MS = 60_000;

/**
 * What a client shows: id, label, used percent, reset time and pool. `readAt` and `source` do not
 * count, and a reset time is not a change when it is the projected end of a window that has not
 * started (0% used rolls forward with every read) or differs by under `RESET_DRIFT_MS`.
 */
export function hasSameWindows(a: UsageSnapshot, b: UsageSnapshot): boolean {
  if (a.windows.length !== b.windows.length) return false;
  const left = sortedWindows(a);
  const right = sortedWindows(b);
  return left.every((window, index) => {
    const other = right[index];
    return other !== undefined && isSameWindow(window, other);
  });
}

function sortedWindows(snapshot: UsageSnapshot): QuotaWindow[] {
  const key = (w: QuotaWindow): string => `${w.id}\u0000${w.pool ?? ""}`;
  return [...snapshot.windows].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
}

function isSameWindow(a: QuotaWindow, b: QuotaWindow): boolean {
  if (
    a.id !== b.id ||
    a.label !== b.label ||
    a.usedPercent !== b.usedPercent ||
    a.pool !== b.pool
  ) {
    return false;
  }
  if (a.usedPercent === 0 || a.resetsAt === b.resetsAt) return true;
  if (a.resetsAt === null || b.resetsAt === null) return false;
  return Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt)) < RESET_DRIFT_MS;
}
