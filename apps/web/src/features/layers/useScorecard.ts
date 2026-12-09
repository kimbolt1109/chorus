import type { ModelScorecardEntry } from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

export interface ScorecardReading {
  /** Null until the first read lands. */
  entries: ModelScorecardEntry[] | null;
  error: string | null;
  /** Reads now, outside `refreshKey`. */
  reload(): Promise<void>;
}

/**
 * `orchestration.scorecard`, the same read Settings uses. It reads when the page connects and
 * again when `refreshKey` changes, which the page ties to the newest finished handoff.
 */
export function useScorecard(refreshKey: string): ScorecardReading {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [entries, setEntries] = useState<ModelScorecardEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await client.call("orchestration.scorecard", {});
      if (mine !== latest.current) return;
      setEntries(result.entries);
      setError(null);
    } catch (failure) {
      if (mine !== latest.current) return;
      setError(failure instanceof Error ? failure.message : "Could not read the scorecard.");
    }
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [connection, reload, refreshKey]);

  return { entries, error, reload };
}
