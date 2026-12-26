import { appendTail } from "@chorus/core";
import { useContext, useEffect, useState } from "react";

import { RpcContext } from "@/features/sync/useRpc";

/**
 * The text a running command or thought is streaming, or null before its first chunk. The server
 * saves only some snapshots of such an item, so this is what shows it grow. The last text is kept
 * after the item stops.
 */
export function useLiveOutput(
  threadId: string | undefined,
  itemId: string,
  running: boolean,
): string | null {
  const rpc = useContext(RpcContext);
  const [liveOutput, setLiveOutput] = useState<string | null>(null);

  useEffect(() => {
    if (!running || !threadId || !rpc) return;
    let active = true;
    const unsubscribe = rpc.client.subscribe(
      { kind: "output", threadId, itemId },
      {
        snapshot: () => undefined,
        event: () => undefined,
        synced: () => undefined,
        ended: () => undefined,
        output: (mode, text) => {
          if (!active) return;
          setLiveOutput((current) => appendTail(mode === "replace" ? "" : (current ?? ""), text));
        },
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [rpc, running, threadId, itemId]);

  return liveOutput;
}
