import { ConflictError, type TeamRun } from "@chorus/core";

import type { UnfinishedOperation, WorkspaceGit } from "@/domain/git/workspaceGit.js";

/**
 * Merges a run's integration branch into the branch the project folder has checked out. That folder
 * is the owner's: it is refused untouched while they have a git operation half done there, and a
 * merge that conflicts is taken back.
 */
export async function mergeIntoProject(
  git: WorkspaceGit,
  run: TeamRun,
  integrationBranch: string,
  projectPath: string,
  message: string,
): Promise<string> {
  const unfinished = await git.unfinishedOperation(projectPath);
  if (unfinished !== null) throw new ConflictError(describeUnfinished(unfinished));
  if (run.baseBranch !== null) {
    const { current } = await git.branches(projectPath);
    if (current !== run.baseBranch) {
      throw new ConflictError(
        `Cannot merge "${integrationBranch}" into "${run.baseBranch}": repository is on "${current ?? "(detached HEAD)"}"`,
      );
    }
  }
  const merged = await git.merge(projectPath, integrationBranch, message);
  if (merged.ok) return merged.commit;
  await git.abortMerge(projectPath);
  throw new ConflictError(
    `Merging "${integrationBranch}" into base branch conflicted on: ${merged.conflicts.join(", ")}`,
  );
}

function describeUnfinished(operation: UnfinishedOperation): string {
  return operation === "conflict"
    ? "This project has files with unresolved conflicts. Resolve them first."
    : `You have a ${operation} in progress in this project. Finish or abort it first.`;
}
