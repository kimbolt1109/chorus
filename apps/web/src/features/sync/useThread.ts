import { useSyncExternalStore } from "react";

import { useRpc } from "./useRpc";

export function useThread(threadId: string) {
  const store = useRpc().stores.thread(threadId);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
