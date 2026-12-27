import { createContext, useContext } from "react";

/** Opens the dialog that adds a fact to the project; null where this device cannot. */
export const RememberContext = createContext<((words: string) => void) | null>(null);

export function useRemember(): ((words: string) => void) | null {
  return useContext(RememberContext);
}
