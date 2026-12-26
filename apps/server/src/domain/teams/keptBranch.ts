import type { PriorAttempt } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

/**
 * A worktree that continues the kept branch, or a new branch from its tip when the branch is
 * checked out elsewhere. Null when nothing was kept or the branch is gone.
 */
export async function continueKeptBranch(
  deps: { git: WorkspaceGit; logger: Logger },
  request: {
    projectPath: string;
    path: string;
    prior: PriorAttempt | undefined;
    newBranch: string;
  },
): Promise<{ path: string; branch: string; baseRef: string } | null> {
  const { projectPath, path, prior, newBranch } = request;
  const branch = prior?.branch;
  const baseRef = prior?.baseRef;
  if (branch === undefined || baseRef === undefined) return null;
  try {
    const options = { path, branch, baseRef: branch, existingBranch: true };
    await deps.git.createWorktree(projectPath, options);
    return { path, branch, baseRef };
  } catch (error) {
    deps.logger.warn("could not check out the kept branch", { branch, error });
  }
  try {
    await deps.git.createWorktree(projectPath, { path, branch: newBranch, baseRef: branch });
    return { path, branch: newBranch, baseRef };
  } catch (error) {
    deps.logger.warn("could not branch from the kept work", { branch, error });
    return null;
  }
}
