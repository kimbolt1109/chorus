import type { Council } from "@chorus/core";
import { useEffect, useState } from "react";

import { useConnectionState } from "@/features/sync/useConnectionState";
import { useRpc } from "@/features/sync/useRpc";

/**
 * The councils asked so far, read once the connection is open, so a new council can start from
 * the last one's seats. Null until they arrive; empty when they cannot be read.
 */
export function useRecentCouncils(): Council[] | null {
  const { client } = useRpc();
  const connection = useConnectionState();
  const [councils, setCouncils] = useState<Council[] | null>(null);

  useEffect(() => {
    if (connection !== "open") return;
    let live = true;
    client.call("councils.list", {}).then(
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
