import type { RequestState, Run, ThreadItem } from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";

/** The most a snapshot or a history page holds of a thread, in bytes of its stored JSON. */
export const THREAD_WINDOW_MAX_BYTES = 2 * 1024 * 1024;

export interface ThreadWindow {
  /** Oldest first. */
  runs: Run[];
  items: ThreadItem[];
  requests: RequestState[];
  hasOlder: boolean;
}

export interface ThreadWindowPage {
  /** Only runs before this one; the newest of the thread when left out. */
  beforeOrdinal?: number;
  maxRuns: number;
  maxBytes?: number;
}

/**
 * The newest runs that fit in both limits, and always at least one, so paging back never stops
 * short. When that one run is too large by itself, the window holds its newest entries and a line
 * that says how many are left out.
 */
export function readThreadWindow(
  store: StoreReader,
  threadId: string,
  page: ThreadWindowPage,
): ThreadWindow {
  const maxBytes = page.maxBytes ?? THREAD_WINDOW_MAX_BYTES;
  const found = store.listRuns(threadId, {
    ...(page.beforeOrdinal === undefined ? {} : { beforeOrdinal: page.beforeOrdinal }),
    limit: page.maxRuns + 1,
  });
  const candidates = found.slice(0, page.maxRuns);
  const sizes = store.measureRuns(candidates.map((run) => run.id));
  const sizeOf = (run: Run): number => sizes.get(run.id) ?? 0;

  const newestFirst: Run[] = [];
  let bytes = 0;
  for (const run of candidates) {
    bytes += sizeOf(run);
    if (newestFirst.length > 0 && bytes > maxBytes) break;
    newestFirst.push(run);
  }
  const runs = newestFirst.toReversed();
  const runIds = runs.map((run) => run.id);
  const newest = newestFirst[0];
  return {
    runs,
    items:
      newest !== undefined && sizeOf(newest) > maxBytes
        ? newestEntries(store, newest.id, maxBytes)
        : store.listItems(runIds),
    requests: store.listRequests(threadId, { runIds }),
    hasOlder: found.length > runs.length,
  };
}

function newestEntries(store: StoreReader, runId: string, maxBytes: number): ThreadItem[] {
  const { items, omitted } = store.listNewestItems(runId, maxBytes);
  if (omitted === 0) return items;
  const count = omitted === 1 ? "1 earlier entry is" : `${omitted} earlier entries are`;
  // An ordinary notice, so every client shows it as a line without knowing about windows.
  const line: ThreadItem = {
    runId,
    item: {
      type: "notice",
      id: `${runId}:earlier-entries`,
      status: "completed",
      level: "info",
      text: `This turn is very long. ${count} not shown.`,
    },
  };
  return [line, ...items];
}
