import type { BackendCliOverview } from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

export interface BackendsState {
  /** Null until the first `backends.list` answer arrives. */
  readonly overviews: readonly BackendCliOverview[] | null;
  readonly error: string | null;
  reload(): Promise<void>;
}

/** Reads each coding tool's account, settings file and saved backends. Reloads on reconnect. */
export function useBackends(): BackendsState {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [overviews, setOverviews] = useState<readonly BackendCliOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);

  const reload = useCallback(async () => {
    const current = ++revision.current;
    try {
      const result = await client.call("backends.list", {});
      if (current !== revision.current) return;
      setOverviews(result.clis);
      setError(null);
    } catch (failure) {
      if (current !== revision.current) return;
      setError(failure instanceof Error ? failure.message : "Could not read the coding tools.");
    }
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    void reload();
  }, [connection, reload]);

  return { overviews, error, reload };
}
