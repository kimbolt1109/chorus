import { useSyncExternalStore } from "react";

import { useRpc } from "./useRpc";

export function useShell() {
  const { shell } = useRpc().stores;
  return useSyncExternalStore(shell.subscribe, shell.getSnapshot);
}
