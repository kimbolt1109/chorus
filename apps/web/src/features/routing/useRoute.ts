import { useSyncExternalStore } from "react";

import { parseRoute, subscribeToRoute } from "./routes";

export function useRoute() {
  const key = useSyncExternalStore(subscribeToRoute, () => location.pathname + location.search);
  const queryStart = key.indexOf("?");
  const pathname = queryStart >= 0 ? key.slice(0, queryStart) : key;
  const search = queryStart >= 0 ? key.slice(queryStart) : "";
  return parseRoute(pathname, search);
}
