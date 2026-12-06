import { useSyncExternalStore } from "react";

import { useRpc } from "./useRpc";

export function useTeamRun(runId: string) {
  const store = useRpc().stores.team(runId);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
