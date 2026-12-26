import type { CouncilSummary } from "@chorus/core";
import { useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

/**
 * The newest council, read once the connection is open, so a new one can start from its seats.
 * Null until it arrives; empty when there is none or it cannot be read.
 */
export function useRecentCouncils(): CouncilSummary[] | null {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [councils, setCouncils] = useState<CouncilSummary[] | null>(null);

  useEffect(() => {
    if (connection !== "open") return;
    let live = true;
    client.call("councils.list", { limit: 1 }).then(
      (loaded) => {
        if (live) setCouncils(loaded.councils);
      },
      () => {
        if (live) setCouncils([]);
      },
    );
    return () => {
      live = false;
    };
  }, [client, connection]);

  return councils;
}
