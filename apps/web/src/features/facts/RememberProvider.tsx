import { useState, type ReactNode } from "react";

import { useWriteAccess } from "@/features/sync/useWriteAccess";

import { FactChangeDialog } from "./FactChangeDialog";
import { RememberContext } from "./RememberContext";

/** Lets the owner's messages below it be remembered as facts of the project. */
export function RememberProvider({
  projectId,
  children,
}: {
  /** Null outside a project, where there is no file to write to. */
  projectId: string | null;
  children: ReactNode;
}) {
  const [words, setWords] = useState<string | null>(null);
  const mayWrite = useWriteAccess(projectId !== null, words);
  return (
    <RememberContext.Provider value={projectId !== null && mayWrite ? setWords : null}>
      {children}
      {projectId !== null && words !== null && (
        <FactChangeDialog
          projectId={projectId}
          start={{ type: "add", text: words }}
          onDone={() => setWords(null)}
        />
      )}
    </RememberContext.Provider>
  );
}
