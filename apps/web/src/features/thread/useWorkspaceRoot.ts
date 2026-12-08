import { createContext, useContext } from "react";

/** The open thread's workspace root, so transcript cards can show paths relative to it. */
export const WorkspaceRootContext = createContext<string | null>(null);

export function useWorkspaceRoot(): string | null {
  return useContext(WorkspaceRootContext);
}
