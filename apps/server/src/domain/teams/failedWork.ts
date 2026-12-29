import {
  ConflictError,
  priorAttemptOf,
  type PriorAttempt,
  type Project,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import type { Logger } from "@/lib/logger.js";

import { runLoadsEnvFile, settingsChangedReason } from "./agentSettings.js";
import type { FolderSettings } from "./folderSettings.js";
import { lastWordsOf } from "./lastWords.js";
import { pathsChangedSince } from "./teamHandoffs.js";
import { commitIfDirty, describeError } from "./teamSessionPool.js";

export interface FailedWorkDeps {
  git: WorkspaceGit;
  folderSettings: Pick<FolderSettings, "changed">;
  store: Pick<Store, "getThread" | "listRuns" | "listItemsOfType">;
  providers: Pick<ProviderRegistryPort, "getEntry">;
  logger: Logger;
}

export interface KeptWork {
  prior: PriorAttempt;
  /** A folder holding work that was not committed, typically refused by a hook; it must stay. */
  unsaved: { path: string; error: string } | null;
  /** The branch that held the work, when it is gone. */
  lostBranch?: string;
}

/**
 * What a retry of a failed task starts from. The work of one that is alone at it keeps its branch,
 * with whatever was left uncommitted committed to it first, unless a check left that. The task starts
 * over when that branch could not be merged, when its folder's agent settings changed, and when
 * attempts compete, which each start clean.
 */
export async function keepFailedWork(
  deps: FailedWorkDeps,
  run: TeamRun,
  project: Project,
  task: TeamTask,
  isAlone = task.planned.topology === "solo",
): Promise<KeptWork> {
  const prior = priorAttemptOf(task, lastWordsOf(deps.store, task));
  const startOver = { prior, unsaved: null };
  const { branch } = task;
  const worktree = workerWorktree(deps, task);
  if (!isAlone || task.unmergeable || task.freshRetry) return startOver;
  if (branch === null) {
    // The last retry never got a worker into a folder, so what it kept is still what to continue.
    const { branch: keptName, baseRef } = task.priorAttempt ?? {};
    if (keptName === undefined || baseRef === undefined) return startOver;
    const { uncommittedLeft } = task.priorAttempt ?? {};
    return { prior: { ...prior, branch: keptName, baseRef, uncommittedLeft }, unsaved: null };
  }
  if (worktree === null) {
    // The owner deleted the thread. Its branch is still there, unless that was deleted too.
    const tip = run.integrationBranch ?? "HEAD";
    const baseRef = await deps.git.mergeBase(project.path, branch, tip);
    if (baseRef === null) return { ...startOver, lostBranch: branch };
    return { prior: { ...prior, branch, baseRef }, unsaved: null };
  }
  const kept = { prior: { ...prior, branch, baseRef: worktree.baseRef }, unsaved: null };
  try {
    const listed = await deps.git.listWorktrees(project.path);
    const key = worktreePathKey(worktree.path);
    const entry = listed.find((e) => worktreePathKey(e.path) === key);
    if (entry === undefined) return kept;
    // Detached, mid-rebase or switched: not one to commit in, and removing it would lose its files.
    if (entry.branch !== branch) {
      const reason = `it is no longer on ${branch}`;
      return holdFolder(deps, project, kept.prior, worktree.path, reason);
    }
    if (task.checkLeft === true) return kept;
    const envFile = runLoadsEnvFile(deps.providers, run, task);
    const edited = await deps.folderSettings.changed(run.id, worktree, envFile);
    if (edited.length > 0) {
      const reason = `${settingsChangedReason(edited)}; the retry starts over, and earlier commits stay on ${branch}`;
      return holdFolder(deps, project, prior, worktree.path, reason);
    }
    await commitIfDirty(
      deps.git,
      worktree.path,
      `team(${run.id}): ${task.planned.id} kept for a retry`,
    );
  } catch (error) {
    deps.logger.warn("could not save the failed attempt's work", { taskId: task.id, error });
    return holdFolder(deps, project, kept.prior, worktree.path, describeError(error));
  }
  return kept;
}

/**
 * Keeps the folder of work that did not reach the branch. Locked, so that no later retry, merge or
 * finished run removes it.
 */
async function holdFolder(
  deps: FailedWorkDeps,
  project: Project,
  prior: PriorAttempt,
  path: string,
  error: string,
): Promise<KeptWork> {
  await deps.git
    .lockWorktree(project.path, path, "Uriel kept this folder: it holds uncommitted work")
    .catch((cause: unknown) => {
      deps.logger.warn("could not lock the kept folder", { path, error: cause });
    });
  return { prior: { ...prior, uncommittedLeft: true }, unsaved: { path, error } };
}

/**
 * Whether a retry can just ask the reviewers who are missing: the last round lost one, the user
 * added no note, and the folder holds exactly the commit the others judged. A solo retry commits
 * what was edited since; a staged or competing one would reset or remove it, so it is refused.
 */
export async function canResumeReview(
  deps: FailedWorkDeps,
  task: TeamTask,
  note: string,
): Promise<boolean> {
  if (!task.reviewGap || task.result === null) return false;
  const edited = await editedSinceReview(deps, task);
  if (edited?.length === 0) return note === "";
  if (edited !== null && task.planned.topology !== "solo") {
    throw new ConflictError(
      `Task "${task.planned.id}" was edited after its review (${edited.join(", ")}), and a retry would delete that. Commit or discard it in ${workerWorktree(deps, task)?.path}, then retry.`,
    );
  }
  return false;
}

/**
 * Whether a retry can just merge again: the work was finished, and passed if it was reviewed, and
 * the user added no note for the agent. It is the same merge, so it takes what the first one would.
 */
export function canMergeAgain(task: TeamTask, note: string): boolean {
  return task.mergeGap === true && task.branch !== null && note === "";
}

/** Whether the task's folder still holds exactly the commit its last reviewers were shown. */
export async function reviewStands(deps: FailedWorkDeps, task: TeamTask): Promise<boolean> {
  return (await editedSinceReview(deps, task))?.length === 0;
}

/**
 * What was edited on top of the reviewed commit; null when the folder is on another commit or cannot
 * be read. The reviewers read the folder and the merge takes the commit, so both have to be the same.
 */
async function editedSinceReview(deps: FailedWorkDeps, task: TeamTask): Promise<string[] | null> {
  const worktree = workerWorktree(deps, task);
  if (worktree === null || task.reviewedCommit === undefined) return null;
  const head = await deps.git.headCommit(worktree.path).catch(() => null);
  if (head !== task.reviewedCommit) return null;
  return pathsChangedSince(deps.git, worktree.path, "HEAD").catch(() => null);
}

function workerWorktree(deps: FailedWorkDeps, task: TeamTask) {
  return task.activeThreadId === null
    ? null
    : (deps.store.getThread(task.activeThreadId)?.worktree ?? null);
}
