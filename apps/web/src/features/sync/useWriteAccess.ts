import { useEffect, useState } from "react";

import { useConnectionState } from "./useConnectionState";
import { useRpc } from "./useRpc";

/**
 * Whether this device may change files, so that what the server would refuse is not offered. False
 * until the server has said so, and with a server that does not know the question.
 */
export function useWriteAccess(isNeeded = true): boolean {
  const { client } = useRpc();
  const isOpen = useConnectionState() === "open";
  const [mayWrite, setMayWrite] = useState(false);
  useEffect(() => {
    if (!isNeeded || !isOpen) return;
    let isCurrent = true;
    const ask = async (): Promise<void> => {
      let answer = false;
      try {
        answer = (await client.call("devices.access", {})).filesystemWrite;
      } catch {
        answer = false;
      }
      if (isCurrent) setMayWrite(answer);
    };
    void ask();
    return () => {
      isCurrent = false;
    };
  }, [client, isNeeded, isOpen]);
  return isNeeded && mayWrite;
}
