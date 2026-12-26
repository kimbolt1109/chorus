import { branchWriters } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import type { TeamPersistence } from "./teamPersistence.js";

export interface AuthorTurn {
  runId: string;
  taskId: string;
  profileId: string;
  /** The task folder the turn works in. */
  cwd: string;
  /** The branch holds nothing of any earlier attempt. */
  freshBranch: boolean;
  /** What a turn must change to count: any file, or only the commit where the rest is reset. */
  measure: "files" | "commit";
}

/**
 * Records a worker as a writer of its task's branch before its turn, so that a turn nobody sees end
 * still counts. Call the returned function when the turn is over: a turn that changed nothing does
 * not make its provider an author.
 */
export async function noteBranchAuthor(
  deps: { git: WorkspaceGit; persistence: TeamPersistence },
  turn: AuthorTurn,
): Promise<() => Promise<void>> {
  const { runId, taskId, profileId, cwd, measure } = turn;
  const read = (): Promise<string | null> =>
    (measure === "files" ? deps.git.snapshot(cwd) : deps.git.headCommit(cwd)).catch(() => null);
  const before = await read();
  let added = false;
  deps.persistence.updateTask(runId, taskId, (current) => {
    const authors = turn.freshBranch ? [] : branchWriters(current);
    added = !authors.includes(profileId);
    return { ...current, branchAuthors: added ? [...authors, profileId] : authors };
  });
  return async () => {
    if (!added || before === null || (await read()) !== before) return;
    deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      branchAuthors: current.branchAuthors?.filter((id) => id !== profileId),
    }));
  };
}
