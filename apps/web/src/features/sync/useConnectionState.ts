import { useSyncExternalStore } from "react";

import { useRpc } from "./useRpc";

export function useConnectionState() {
  const { client } = useRpc();
  return useSyncExternalStore(client.onStateChange, () => client.state);
}
