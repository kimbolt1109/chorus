import { createContext, useContext } from "react";

/**
 * Opens the New team run dialog from anywhere in the shell (the sidebar, the palette, the
 * Layers suggestion card). Provided by the workspace in `App.tsx`, where the dialog overlay
 * state lives; null when no provider is mounted.
 */
export const NewTeamRunOpenerContext = createContext<(() => void) | null>(null);

export function useOpenNewTeamRun(): (() => void) | null {
  return useContext(NewTeamRunOpenerContext);
}
