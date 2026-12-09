import type { OrchestrationTopologySnapshot } from "@chorus/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

import { TOPOLOGY_POLL_MS } from "./layersModel";

export interface TopologyReading {
  topology: OrchestrationTopologySnapshot | null;
  /** Set when the last read failed; `topology` keeps the previous good reading. */
  error: string | null;
  /** Reads now, outside the poll. */
  refresh(): Promise<void>;
}

/**
 * `orchestration.topology`, read when the page opens and every 3 s while the document is visible.
 * Hiding the tab stops the timer; showing it reads at once and starts it again.
 */
export function useTopology(): TopologyReading {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [topology, setTopology] = useState<OrchestrationTopologySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const reading = await client.call("orchestration.topology", {});
      if (mine !== latest.current) return;
      setTopology(reading);
      setError(null);
    } catch (failure) {
      if (mine !== latest.current) return;
      setError(failure instanceof Error ? failure.message : "Could not read the layers.");
    }
  }, [client]);

  useEffect(() => {
    if (connection !== "open") return;
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      timer = window.setInterval(() => void refresh(), TOPOLOGY_POLL_MS);
    };
    const stop = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        void refresh();
        start();
      }
    };
    void refresh();
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      latest.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connection, refresh]);

  return { topology, error, refresh };
}
