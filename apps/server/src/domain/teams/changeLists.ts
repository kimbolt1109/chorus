import { listChangedFiles, type ChangedFiles, type TeamTask } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

type Deps = { git: Pick<WorkspaceGit, "diff">; logger: Logger };

/** What git sees changed in `cwd` between two commits; null when it cannot tell. */
export async function changedBetween(
  { git, logger }: Deps,
  cwd: string,
  from: string,
  to: string,
): Promise<ChangedFiles | null> {
  try {
    const { files } = await git.diff(cwd, from, to, { maxFileBytes: 0, maxTotalBytes: 0 });
    return listChangedFiles(
      files.map(({ path, oldPath, additions, deletions, binary }) => ({
        path,
        ...(oldPath === undefined || oldPath === path ? {} : { oldPath }),
        added: additions,
        removed: deletions,
        ...(binary ? { binary } : {}),
      })),
    );
  } catch (error) {
    logger.warn("could not list the files of a change", { cwd, from, to, error });
    return null;
  }
}

export interface ReviewScope {
  /** All the task changed since `baseRef`. */
  changed: ChangedFiles | null;
  /** What changed since the last round; null when that is unknown or nothing did. */
  sinceLastRound: { commit: string; changed: ChangedFiles } | null;
}

/** What the reviewers of `round` are to look at, in a folder whose HEAD they judge. */
export async function reviewScope(
  deps: Deps,
  task: Pick<TeamTask, "verdicts">,
  worktree: { path: string; baseRef: string },
  round: number,
): Promise<ReviewScope> {
  const changed = await changedBetween(deps, worktree.path, worktree.baseRef, "HEAD");
  const judged = task.verdicts.findLast((verdict) => verdict.round === round - 1)?.commit;
  if (judged === undefined) return { changed, sinceLastRound: null };
  const since = await changedBetween(deps, worktree.path, judged, "HEAD");
  const isTold = since !== null && since.total > 0;
  return { changed, sinceLastRound: isTold ? { commit: judged, changed: since } : null };
}
