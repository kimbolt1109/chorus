import { createContext, useContext } from "react";

import type { TeamSetup } from "@/features/team-setup/teamSetup";

/** What a caller can fill in before the New team run window opens. */
export interface NewTeamRunStart {
  projectId?: string;
  goal?: string;
  setup?: TeamSetup;
}

export type OpenNewTeamRun = (start?: NewTeamRunStart) => void;

/**
 * Opens the New team run window from anywhere in the shell (the sidebar, the palette, the home
 * composer, the Layers suggestion card, a council's verdict), optionally filled in. Provided by
 * the workspace in `App.tsx`, where the overlay state lives; null when no provider is mounted.
 */
export const NewTeamRunOpenerContext = createContext<OpenNewTeamRun | null>(null);

export function useOpenNewTeamRun(): OpenNewTeamRun | null {
  return useContext(NewTeamRunOpenerContext);
}
