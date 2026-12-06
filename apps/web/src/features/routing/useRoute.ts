import { useSyncExternalStore } from "react";

import { parseRoute, subscribeToRoute } from "./routes";

export function useRoute() {
  const path = useSyncExternalStore(subscribeToRoute, () => location.pathname);
  return parseRoute(path);
}
