import { useState } from "react";

import { useRpc } from "@/features/sync/useRpc";

import {
  connectedPages,
  mergePages,
  nextPageBefore,
  type HistoryPage,
  type TranscriptPart,
} from "./historyPages";

const HISTORY_PAGE_RUNS = 20;

/** Earlier turns of a thread, loaded page by page in front of the live window. */
export function useHistoryPages(
  threadId: string,
  live: (TranscriptPart & { hasOlder: boolean }) | null,
) {
  const { client } = useRpc();
  const [loaded, setLoaded] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const pages = live === null ? null : connectedPages(loaded, live);
  const hasOlder = pages?.hasOlder ?? live?.hasOlder ?? false;

  /** Loads the next page; `beforeShowing` runs just before its turns are added. */
  async function loadOlder(beforeShowing: () => void) {
    if (live === null || loading || !hasOlder) return;
    setLoading(true);
    try {
      const before = nextPageBefore(pages, live);
      const page = await client.call("threads.history", {
        threadId,
        beforeOrdinal: before,
        maxRuns: HISTORY_PAGE_RUNS,
      });
      beforeShowing();
      setLoaded(mergePages(pages, page, before));
    } finally {
      setLoading(false);
    }
  }

  return { pages, hasOlder, loading, loadOlder };
}
