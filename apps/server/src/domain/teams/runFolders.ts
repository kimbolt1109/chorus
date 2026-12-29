import { basename, dirname } from "node:path";

import type { TeamRun, Thread } from "@chorus/core";

import type { WorkspaceGit, WorktreeInfo } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import type { Logger } from "@/lib/logger.js";

import { removeTaskFolders, removeWorktreeSafely } from "./taskFolders.js";
import type { TeamIntegration } from "./teamIntegration.js";
import type { TeamPersistence } from "./teamPersistence.js";

/** Starts the name of the folder a base check runs in, inside the run's worktree folder. */
export const BASELINE_PREFIX = "baseline-";

export interface RunFoldersDeps {
  store: Store;
  git: WorkspaceGit;
  integration: Pick<
    TeamIntegration,
    "integrationPath" | "isIntegrationFolder" | "removeIntegrationWorktree"
  >;
  logger: Logger;
}

/**
 * Removes the worktrees of a run in which nothing works any more. Those that no thread names were
 * being made when Uriel died, or belonged to a base check, or an agent made them; they go as well.
 */
export async function cleanupAllRunWorktrees(
  input: RunFoldersDeps & {
    persistence: Pick<TeamPersistence, "postSystem">;
    run: TeamRun;
    projectPath: string;
    includeIntegration: boolean;
    /** What happens to a folder with files in no commit; a copy is the default. */
    unsaved?: "copy" | "keep";
  },
): Promise<void> {
  const { store, integration, run, projectPath } = input;
  const named = [
    ...threadsOf(store, run).map(({ worktree }) => worktree?.path),
    ...store.listTeamTasks(run.id).map(({ pipeline }) => pipeline?.worktreePath),
  ].filter(
    (path): path is string => path != null && !integration.isIntegrationFolder(run.id, path),
  );
  const known = new Set(named.map(worktreePathKey));
  const listed = await listRunFolders(input, run, projectPath);
  const isBaseline = ({ path }: WorktreeInfo) => basename(path).startsWith(BASELINE_PREFIX);
  const unnamed = listed.filter(
    (entry) =>
      !isBaseline(entry) &&
      !integration.isIntegrationFolder(run.id, entry.path) &&
      !known.has(worktreePathKey(entry.path)),
  );

  const paths = [...named, ...unnamed.map(({ path }) => path)];
  await removeTaskFolders(input, run.id, projectPath, paths, input.unsaved);
  await Promise.all(
    listed
      .filter(isBaseline)
      .map(({ path }) => removeWorktreeSafely(input.git, projectPath, path, input.logger)),
  );
  await deleteUnusedBranches(input, run, projectPath, unnamed, listed);
  if (input.includeIntegration) await integration.removeIntegrationWorktree(run, projectPath);
}

/**
 * Call when Uriel has started again, before anything looks at the run's folders. What git left of
 * one that it was stopped in the middle of making would pass for a folder with deleted files.
 */
export async function removeHalfMadeFolders(
  deps: RunFoldersDeps,
  run: TeamRun,
  projectPath: string,
): Promise<void> {
  const listed = await listRunFolders(deps, run, projectPath);
  const halfMade = listed.filter((entry) => entry.halfMade);
  for (const { path } of halfMade) {
    await removeWorktreeSafely(deps.git, projectPath, path, deps.logger);
  }
  await deleteUnusedBranches(deps, run, projectPath, halfMade, listed);
}

function threadsOf(store: Store, run: TeamRun): Thread[] {
  return store
    .listThreads({ projectId: run.projectId, includeArchived: true })
    .filter(({ team }) => team?.runId === run.id);
}

/** The worktrees right inside the run's own folder. */
async function listRunFolders(
  { git, integration, logger }: RunFoldersDeps,
  run: TeamRun,
  projectPath: string,
): Promise<WorktreeInfo[]> {
  const folder = worktreePathKey(dirname(integration.integrationPath(run.id)));
  try {
    const listed = await git.listWorktrees(projectPath);
    return listed.filter(({ path }) => worktreePathKey(dirname(path)) === folder);
  } catch (error) {
    logger.warn("could not look for the folders of a run", { runId: run.id, projectPath, error });
    return [];
  }
}

/** Deletes the branches of removed folders that have no commits of their own and that nothing names. */
async function deleteUnusedBranches(
  { store, git, integration, logger }: RunFoldersDeps,
  run: TeamRun,
  projectPath: string,
  removed: readonly WorktreeInfo[],
  listed: readonly WorktreeInfo[],
): Promise<void> {
  const named = new Set([
    run.integrationBranch,
    ...store.listTeamTasks(run.id).flatMap((task) => [task.branch, task.priorAttempt?.branch]),
    ...threadsOf(store, run).map(({ worktree }) => worktree?.branch),
  ]);
  const unused = removed.flatMap(({ branch }) =>
    branch?.startsWith("chorus/") && !named.has(branch) ? [branch] : [],
  );
  if (unused.length === 0) return;
  // Git looks from where it is called whether a branch is merged: into the run's work, if that is
  // still there, or else into the owner's.
  const merged = listed.find(
    ({ path, missing, halfMade }) =>
      !missing && !halfMade && integration.isIntegrationFolder(run.id, path),
  );
  try {
    await git.deleteMergedBranches(merged?.path ?? projectPath, unused, "HEAD");
  } catch (error) {
    logger.warn("could not delete branches nobody used", { runId: run.id, unused, error });
  }
}
