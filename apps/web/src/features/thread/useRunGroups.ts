import { useEffect, useMemo, useRef } from "react";

import { joinHistory, type HistoryPage, type TranscriptPart } from "./historyPages";
import { groupByRun, reuseGroups, type RunGroup } from "./transcript";

/**
 * The turns on screen, oldest first. A turn that did not change keeps its group object from one
 * update to the next, so that drawing it can be skipped.
 */
export function useRunGroups(
  live: TranscriptPart | null,
  pages: HistoryPage | null,
): readonly RunGroup[] {
  const shown = useRef<readonly RunGroup[]>([]);
  const groups = useMemo(
    () => (live === null ? [] : reuseGroups(shown.current, groupByRun(joinHistory(pages, live)))),
    [live, pages],
  );
  useEffect(() => {
    shown.current = groups;
  }, [groups]);
  return groups;
}
