import type { RequestState, Run, ThreadItem } from "@chorus/core";

/** A stretch of a thread: its turns, what they produced and what they asked for. */
export interface TranscriptPart {
  runs: Run[];
  items: ThreadItem[];
  requests: RequestState[];
}

/** Earlier runs loaded on demand; the thread itself lives in the live snapshot. */
export interface HistoryPage extends TranscriptPart {
  hasOlder: boolean;
  /** The pages hold everything the server has between their oldest run and this ordinal. */
  before: number;
}

/** Prepends the page that was asked for with `before` to the pages already loaded. */
export function mergePages(
  current: HistoryPage | null,
  page: { runs: Run[]; items: ThreadItem[]; requests?: RequestState[]; hasOlder: boolean },
  before: number,
): HistoryPage {
  return {
    runs: [...page.runs, ...(current?.runs ?? [])],
    items: [...page.items, ...(current?.items ?? [])],
    requests: [...(page.requests ?? []), ...(current?.requests ?? [])],
    hasOlder: page.hasOlder,
    before: current?.before ?? before,
  };
}

/**
 * Where the live window begins: its newest runs without a break. An old run that is still going can
 * sit in the live data far below them, and what lies between is not loaded.
 */
function windowStart(live: { runs: readonly Run[] }): number {
  const ordinals = live.runs.map((run) => run.ordinal).sort((a, b) => b - a);
  const end = ordinals.findIndex((ordinal, index) => ordinals[index + 1] !== ordinal - 1);
  return ordinals[end] ?? 1;
}

/**
 * The loaded pages, or null when they no longer reach the live window. A snapshot after a long
 * disconnect starts later than the last one, and a snapshot limited by size can hold fewer runs, so
 * keeping the pages would hide the turns in between.
 */
export function connectedPages(
  pages: HistoryPage | null,
  live: { runs: readonly Run[] },
): HistoryPage | null {
  return pages !== null && windowStart(live) <= pages.before ? pages : null;
}

/** The ordinal to page from: the oldest run already shown without a hole behind it. */
export function nextPageBefore(pages: HistoryPage | null, live: { runs: readonly Run[] }): number {
  if (pages === null) return windowStart(live);
  return Math.min(pages.before, ...pages.runs.map((run) => run.ordinal));
}

/** The pages and the live window as one transcript; the live copy of a run or item wins. */
export function joinHistory(pages: HistoryPage | null, live: TranscriptPart): TranscriptPart {
  if (pages === null) return live;
  const liveRuns = new Set(live.runs.map((run) => run.id));
  if (!pages.runs.some((run) => liveRuns.has(run.id))) {
    return {
      runs: [...pages.runs, ...live.runs],
      items: [...pages.items, ...live.items],
      requests: [...pages.requests, ...live.requests],
    };
  }
  return {
    runs: mergeByKey(pages.runs, live.runs, (run) => run.id),
    items: mergeByKey(pages.items, live.items, (entry) => `${entry.runId}/${entry.item.id}`),
    requests: mergeByKey(pages.requests, live.requests, (state) => state.request.id),
  };
}

function mergeByKey<T>(older: readonly T[], newer: readonly T[], keyOf: (entry: T) => string): T[] {
  const merged = new Map(older.map((entry) => [keyOf(entry), entry]));
  for (const entry of newer) merged.set(keyOf(entry), entry);
  return [...merged.values()];
}
