import { useSyncExternalStore } from "react";

import { useRpc } from "./useRpc";

export function useAutomation() {
  const { automation } = useRpc().stores;
  return useSyncExternalStore(automation.subscribe, automation.getSnapshot);
}
