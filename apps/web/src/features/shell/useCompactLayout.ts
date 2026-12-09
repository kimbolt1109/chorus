import { useSyncExternalStore } from "react";

const COMPACT = "(max-width: 1023px)";

function subscribe(listener: () => void) {
  const media = matchMedia(COMPACT);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

export function useCompactLayout() {
  return useSyncExternalStore(subscribe, () => matchMedia(COMPACT).matches);
}
