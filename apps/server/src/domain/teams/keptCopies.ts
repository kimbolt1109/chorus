import { randomUUID } from "node:crypto";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

/**
 * Keeps a copy of an agent's work that is about to be cleared away and is on no branch; answers with
 * its commit. `scope` is the checkpoint prefix of the folder, `team/<run>/<part>`. The copy lies
 * outside `team/<run>`, which is deleted once the run is merged, because a line in the run tells the
 * owner to look for it.
 */
export function keepCopy(
  git: Pick<WorkspaceGit, "createCheckpoint">,
  cwd: string,
  scope: string,
  copy: { why: "left" | "discarded" | "off-branch"; message: string },
): Promise<string> {
  const name = `${scope.replace(/^team\//, "team-kept/")}/${copy.why}-${randomUUID().slice(0, 8)}`;
  return git.createCheckpoint(cwd, name, copy.message);
}
