import { createContext, useContext } from "react";

/**
 * Called by a block that grows without the thread view rendering again, so a reader at the bottom
 * of the transcript stays there.
 */
export const FollowStreamContext = createContext<() => void>(() => undefined);

export function useFollowStream(): () => void {
  return useContext(FollowStreamContext);
}
