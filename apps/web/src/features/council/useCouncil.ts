import type { Council } from "@chorus/core";
import { useCallback, useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";
import { RpcError } from "@/lib/rpc/createRpcClient";

import { COUNCIL_POLL_MS, isSettled } from "./councilView";

const RETRY_MS = 5000;

export interface CouncilState {
  council: Council | null;
  /** Set when the council could not be read; `missing` when the server says it does not exist. */
  error: string | null;
  missing: boolean;
  /** Replace what is shown with a newer council the caller already holds (a follow-up, a cancel). */
  accept(council: Council): void;
}

/**
 * One council, read with `councils.get`. While it works the council is read again every 1.5 s;
 * reading stops the moment it settles and when the room goes away.
 */
export function useCouncil(councilId: string): CouncilState {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [council, setCouncil] = useState<Council | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const accept = useCallback((next: Council) => {
    setCouncil(next);
    setError(null);
  }, []);

  const polling = !missing && (council === null || !isSettled(council.status));

  useEffect(() => {
    if (connection !== "open" || !polling) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function read() {
      let next = COUNCIL_POLL_MS;
      try {
        const loaded = await client.call("councils.get", { councilId });
        if (cancelled) return;
        setCouncil(loaded.council);
        setError(null);
        if (isSettled(loaded.council.status)) return;
      } catch (failure) {
        if (cancelled) return;
        if (failure instanceof RpcError && failure.code === "not_found") {
          setMissing(true);
          return;
        }
        setError(failure instanceof Error ? failure.message : "Could not read the council.");
        next = RETRY_MS;
      }
      timer = setTimeout(() => void read(), next);
    }

    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, connection, councilId, polling]);

  return { council, error, missing, accept };
}
