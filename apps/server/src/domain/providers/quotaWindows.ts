import type { QuotaWindow, UsageSnapshot } from "@chorus/core";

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
