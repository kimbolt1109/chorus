import type { RequestState, Run, ThreadItem } from "@chorus/core";

/** Earlier runs loaded on demand; the thread itself lives in the live snapshot. */
export interface HistoryPage {
  runs: Run[];
  items: ThreadItem[];
  requests: RequestState[];
  hasOlder: boolean;
}

/** Prepends a history page's runs and items to the pages already loaded. */
export function mergePages(
  current: HistoryPage | null,
  page: { runs: Run[]; items: ThreadItem[]; requests?: RequestState[]; hasOlder: boolean },
): HistoryPage {
  const incomingRequests = page.requests ?? [];
  if (current === null) {
    return {
      runs: page.runs,
      items: page.items,
      requests: incomingRequests,
      hasOlder: page.hasOlder,
    };
  }
  return {
    runs: [...page.runs, ...current.runs],
    items: [...page.items, ...current.items],
    requests: [...incomingRequests, ...current.requests],
    hasOlder: page.hasOlder,
  };
}

/** The ordinal to page from: the oldest run already shown. */
export function oldestOrdinal(
  older: HistoryPage | null,
  data: { runs: { ordinal: number }[] },
): number {
  const all = [...(older?.runs ?? []), ...data.runs];
  if (all.length === 0) return 1;
  return Math.min(...all.map((run) => run.ordinal));
}
