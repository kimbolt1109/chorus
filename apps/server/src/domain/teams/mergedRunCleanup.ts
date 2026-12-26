import { rmdir } from "node:fs/promises";
import { join } from "node:path";

import type { TeamRun } from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { forgetCheckpoints } from "@/domain/threads/forgetCheckpoints.js";
import { listAllRunsAscending } from "@/domain/threads/threadRecovery.js";
import type { Logger } from "@/lib/logger.js";

export interface MergedRunCleanupDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  git: WorkspaceGit;
  worktreesDir: string;
  logger: Logger;
}

/**
 * Call when a run's work has been merged into the owner's branch and its worktrees are gone. Deletes
 * the run's branches that the owner's branch now contains, its checkpoints and its empty folder. A
 * branch with commits that were not merged, such as a losing or failed attempt, stays. Never throws:
 * the run is finished either way.
 */
export async function cleanUpMergedRun(
  deps: MergedRunCleanupDeps,
  run: TeamRun,
  projectPath: string,
): Promise<void> {
  const { store, git } = deps;
  const attempt = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      deps.logger.warn(`could not delete the ${what} of a merged run`, { runId: run.id, error });
    }
  };
  const threads = store
    .listThreads({ projectId: run.projectId, includeArchived: true })
    .filter((thread) => thread.team?.runId === run.id);

  await attempt("branches", async () => {
    const into = run.baseBranch ?? "HEAD";
    const branches = new Set(
      [
        run.integrationBranch,
        ...store.listTeamTasks(run.id).map((task) => task.branch),
        ...threads.map((thread) => thread.worktree?.branch ?? null),
      ].filter(
        (branch): branch is string => branch?.startsWith("chorus/") === true && branch !== into,
      ),
    );
    await git.deleteMergedBranches(projectPath, [...branches], into);
  });
  await attempt("checkpoints", async () => {
    await git.deleteCheckpoints(projectPath, `team/${run.id}`);
    for (const { id } of threads) {
      const kept = listAllRunsAscending(store, id).filter((turn) => turn.checkpointRef !== null);
      if (kept.length === 0) continue;
      await git.deleteCheckpoints(projectPath, id);
      forgetCheckpoints(
        deps.unitOfWork,
        kept.map((turn) => turn.id),
      );
    }
  });
  // Fails when a worktree with unsaved work was kept in it, which is right.
  await rmdir(join(deps.worktreesDir, `team-${run.id}`)).catch(() => undefined);
}
