import type { RequestState, Run, ThreadItem } from "@chorus/core";

import type { StoreReader } from "@/domain/persistence/store.js";
import { UNFINISHED_RUN_STATUSES } from "@/domain/persistence/storeQueries.js";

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
 * The newest runs that fit in both limits. Always at least one, so paging back never stops short,
 * and always every one back to the oldest that has not ended, because a client drops what arrives
 * for a run it does not hold. When those are too large, the window holds the newest entries of the
 * heavy ones and a line that says how many are left out.
 */
export function readThreadWindow(
  store: StoreReader,
  threadId: string,
  page: ThreadWindowPage,
): ThreadWindow {
  const found = store.listRuns(threadId, {
    ...(page.beforeOrdinal === undefined ? {} : { beforeOrdinal: page.beforeOrdinal }),
    limit: page.maxRuns + 1,
  });
  const candidates = found.slice(0, page.maxRuns);
  const sizes = store.measureRuns(candidates.map((run) => run.id));
  const sizeOf = (run: Run): number => sizes.get(run.id) ?? 0;

  const needed = Math.max(1, candidates.findLastIndex(isUnfinished) + 1);
  const newestFirst = candidates.slice(0, needed);
  const { cutTo, spare } = shareBudget(
    newestFirst.map((run) => ({ id: run.id, bytes: sizeOf(run) })),
    page.maxBytes ?? THREAD_WINDOW_MAX_BYTES,
  );
  let left = spare;
  for (const run of candidates.slice(needed)) {
    left -= sizeOf(run);
    if (left < 0) break;
    newestFirst.push(run);
  }

  const runs = newestFirst.toReversed();
  const runIds = runs.map((run) => run.id);
  return {
    runs,
    items: runIds.flatMap((runId) => {
      const maxBytes = cutTo.get(runId);
      return maxBytes === undefined
        ? store.listItems([runId])
        : newestEntries(store, runId, maxBytes);
    }),
    requests: store.listRequests(threadId, { runIds }),
    hasOlder: found.length > runs.length,
  };
}

function isUnfinished(run: Run): boolean {
  return UNFINISHED_RUN_STATUSES.includes(run.status);
}

/** Light runs stay whole; the heavy ones, in `cutTo`, get an equal part of what those leave. */
function shareBudget(
  runs: readonly { id: string; bytes: number }[],
  maxBytes: number,
): { cutTo: Map<string, number>; spare: number } {
  const cutTo = new Map<string, number>();
  let spare = maxBytes;
  let waiting = runs.length;
  for (const { id, bytes } of runs.toSorted((a, b) => a.bytes - b.bytes)) {
    const share = Math.floor(spare / waiting);
    if (bytes > share) cutTo.set(id, share);
    spare -= Math.min(bytes, share);
    waiting -= 1;
  }
  return { cutTo, spare };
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
