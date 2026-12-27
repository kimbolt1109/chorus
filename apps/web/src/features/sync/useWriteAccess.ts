import { useEffect, useState } from "react";

import { useConnectionState } from "./useConnectionState";
import { useRpc } from "./useRpc";

/**
 * Whether this device may change files, so that what the server would refuse is not offered. False
 * until the server has said so, and with a server that does not know the question.
 *
 * The owner can change what a device may do at any time, and no event tells the device. So it asks
 * again when the page is looked at again and whenever `moment` changes, such as a dialog that opens.
 */
export function useWriteAccess(isNeeded = true, moment: unknown = null): boolean {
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
    const onVisibility = (): void => {
      if (!document.hidden) void ask();
    };
    void ask();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      isCurrent = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, isNeeded, isOpen, moment]);
  return isNeeded && mayWrite;
}
