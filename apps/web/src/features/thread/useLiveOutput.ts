import { appendTail, OUTPUT_TAIL_CHARS } from "@chorus/core";
import { useContext, useEffect, useState } from "react";

import { RpcContext } from "@/features/sync/useRpc";

/** A chatty command sends far more pieces than anyone can read; they are drawn at most this often. */
const DRAW_EVERY_MS = 100;

/**
 * The text a running command, thought or message is streaming, or null before its first chunk. The
 * server saves only some snapshots of such an item, so this is what shows it grow. The last text is
 * kept after the item stops.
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
    let kept = "";
    let arrived = "";
    let timer: number | undefined;

    function draw() {
      window.clearTimeout(timer);
      timer = undefined;
      kept = appendTail(kept, arrived);
      arrived = "";
      setLiveOutput(kept);
    }

    const unsubscribe = rpc.client.subscribe(
      { kind: "output", threadId, itemId },
      {
        snapshot: () => undefined,
        event: () => undefined,
        synced: () => undefined,
        ended: () => undefined,
        output: (mode, text) => {
          if (!active) return;
          if (mode === "replace") {
            kept = "";
            arrived = "";
          }
          arrived += text;
          if (arrived.length > OUTPUT_TAIL_CHARS) arrived = appendTail("", arrived);
          timer ??= window.setTimeout(draw, DRAW_EVERY_MS);
        },
      },
    );
    return () => {
      active = false;
      unsubscribe();
      if (timer !== undefined) draw();
    };
  }, [rpc, running, threadId, itemId]);

  return liveOutput;
}
