import {
  ConflictError,
  mergeIssues,
  type BaseCheck,
  type Project,
  type ReviewIssue,
  type TaskCheck,
  type TaskResult,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { StoreReader } from "@/domain/persistence/store.js";
import type { Logger } from "@/lib/logger.js";

import { changedAgentSettings, settingsChangedReason } from "./agentSettings.js";
import { reviewScope, type ReviewScope } from "./changeLists.js";
import type { TeamChecks } from "./teamChecks.js";
import { pathsChangedSince } from "./teamHandoffs.js";
import type { TeamPersistence } from "./teamPersistence.js";

export interface RoundOpeningDeps {
  store: Pick<StoreReader, "getThread">;
  persistence: TeamPersistence;
  git: WorkspaceGit;
  /** Uriel's own runs of the check command. */
  checks: Pick<TeamChecks, "commandFor" | "runIn" | "compareWithBase">;
  logger: Logger;
}

interface ReviewWorktree {
  path: string;
  branch: string;
  baseRef: string;
}

interface RoundCheck {
  check: TaskCheck | null;
  base: BaseCheck | null;
  alreadyFailing: boolean;
  /** What the check left in the folder, which no reviewer is to be blamed for. */
  leftovers: ReadonlySet<string>;
}

/** What every reviewer of a round is shown, however late it starts. */
export interface RoundMaterial extends RoundCheck, ReviewScope {
  result: TaskResult;
  worktree: ReviewWorktree | null;
  baseRef: string;
  previousIssues: ReviewIssue[];
  /** The commit this round judges; undefined when the task has no folder or git could not tell. */
  commit: string | undefined;
}

export type RoundOpening =
  | { kind: "ready"; material: RoundMaterial }
  /** An implementation task changed no file, which no reviewer has to be paid to find out. */
  | { kind: "unchanged" }
  /** The work must not be shown to a reviewer; `freshRetry`: nor be carried on by a new worker. */
  | { kind: "refused"; reason: string; freshRetry: boolean };

export interface RoundRequest {
  run: TeamRun;
  project: Project;
  task: TeamTask;
  round: number;
  hasReviewers: boolean;
  /** Whether a CLI that opens on this work loads a project env file. */
  readsEnvFile: boolean;
  signal: AbortSignal;
}

/**
 * What happens once per review round, before its first reviewer starts: looks whether anything
 * changed, runs the check, and notes the commit that is judged. Null when the run stopped meanwhile.
 */
export async function openReviewRound(
  deps: RoundOpeningDeps,
  request: RoundRequest,
): Promise<RoundOpening | null> {
  const { run, project, task, round, signal } = request;
  const worktree = reviewWorktreeOf(deps, run, task);
  const { result } = task;
  if (result === null) {
    const reason = "Cannot review task without a worker result";
    return { kind: "refused", reason, freshRetry: false };
  }

  // Once a round has said nothing changed, a worker's reason for that is for reviewers to judge.
  const isUnexplained = round === 1 || !result.openQuestions.some((q) => q.trim() !== "");
  if (task.planned.kind === "implement" && isUnexplained && worktree !== null) {
    const { files } = await deps.git.diffStat(worktree.path, worktree.baseRef, "worktree");
    if (files === 0) return { kind: "unchanged" };
  }

  const checked = await runCheck(deps, run, project, task, worktree, round, signal);
  if (signal.aborted) return null;
  if (worktree !== null) {
    const changed = await changedSettings(deps.git, worktree, request.readsEnvFile);
    if (changed !== null) {
      // Without reviewers nobody has read them, and the next tasks start from what is merged.
      const stopped = request.hasReviewers ? "no reviewer was opened" : "the work was not merged";
      const reason = `${changed}, so ${stopped}. ${afterRefusal(worktree)}`;
      return { kind: "refused", reason, freshRetry: true };
    }
  }
  const commit =
    worktree === null
      ? undefined
      : ((await noteReviewedCommit(deps, run.id, task.id, worktree.path)) ?? undefined);
  const scope =
    worktree === null
      ? { changed: null, sinceLastRound: null }
      : await reviewScope(deps, task, worktree, round);
  if (signal.aborted) return null;
  deps.persistence.updateTask(run.id, task.id, (current) => ({
    ...current,
    changed: scope.changed ?? undefined,
  }));
  return {
    kind: "ready",
    material: {
      ...checked,
      ...scope,
      commit,
      result,
      worktree,
      baseRef: worktree?.baseRef ?? run.baseRef ?? "HEAD",
      previousIssues: mergeIssues(task.verdicts.filter((v) => v.round === round - 1)),
    },
  };
}

/** The folder's agent settings changed after its round had opened. */
export class FolderRefusedError extends ConflictError {}

/**
 * Looks again right before an agent opens in the folder: it can be minutes since the round did, and
 * another agent of the run can have had the worker write there since. `stopped` says what does not
 * happen then.
 */
export async function assertSafeToOpen(
  git: WorkspaceGit,
  worktree: ReviewWorktree | null,
  readsEnvFile: boolean,
  stopped: string,
): Promise<void> {
  if (worktree === null) return;
  const changed = await changedSettings(git, worktree, readsEnvFile);
  if (changed === null) return;
  throw new FolderRefusedError(`${changed}, so ${stopped}. ${afterRefusal(worktree)}`);
}

async function changedSettings(
  git: WorkspaceGit,
  { path, baseRef }: ReviewWorktree,
  envFile: boolean,
): Promise<string | null> {
  const edited = await changedAgentSettings(git, path, baseRef, { envFile });
  return edited.length === 0 ? null : settingsChangedReason(edited);
}

function afterRefusal({ branch }: ReviewWorktree): string {
  return `Read those files, then merge branch ${branch} yourself, or retry the task to start it over`;
}

function reviewWorktreeOf(
  { store }: RoundOpeningDeps,
  run: TeamRun,
  task: TeamTask,
): ReviewWorktree | null {
  const worker = task.activeThreadId === null ? null : store.getThread(task.activeThreadId);
  if (worker?.worktree != null) return worker.worktree;
  const path = task.pipeline?.worktreePath ?? null;
  if (path === null || task.branch === null) return null;
  return { path, branch: task.branch, baseRef: task.pipeline?.baseRef ?? run.baseRef ?? "HEAD" };
}

/**
 * The commit this round is about, which is the one a merge will take. The worker may have put it on
 * a branch of its own, or on none, so without this a merge would find the task's branch empty.
 */
async function noteReviewedCommit(
  { git, persistence }: RoundOpeningDeps,
  runId: string,
  taskId: string,
  folder: string,
): Promise<string | null> {
  const commit = await git.headCommit(folder);
  if (commit === null) return null;
  persistence.updateTask(runId, taskId, (current) => ({ ...current, reviewedCommit: commit }));
  return commit;
}

/**
 * Runs the check command on the finished work, so reviewers judge a real result. It informs the
 * review and does not replace it: a check that was already broken before this task must not send
 * every task back. A failing one is compared with the commit the task branched from, and a task
 * that only fails the same way is marked, so that nothing is scored on it.
 */
async function runCheck(
  { checks, git, persistence, logger }: RoundOpeningDeps,
  run: TeamRun,
  project: Project,
  task: TeamTask,
  worktree: ReviewWorktree | null,
  round: number,
  signal: AbortSignal,
): Promise<RoundCheck> {
  const nothing = { check: null, base: null, alreadyFailing: false, leftovers: new Set<string>() };
  const command = checks.commandFor(run, project);
  if (command === null || worktree === null) return nothing;
  const cwd = worktree.path;
  const result = await checks.runIn(
    run,
    {
      cwd,
      scope: `team/${run.id}/${task.id}`,
      command,
      label: `Task "${task.planned.id}"`,
      confirmFailure: true,
    },
    signal,
  );
  if (result === null) return nothing;
  const { passed, tail, cut, stderrStart, durationMs, output } = result;
  const check: TaskCheck = { command, passed, tail, cut, stderrStart, durationMs, round };
  keepCheck(persistence, run.id, task.id, check);
  const compared = passed
    ? null
    : await checks.compareWithBase(
        run,
        project,
        { command, output, truncated: result.truncated, folder: cwd, commit: worktree.baseRef },
        signal,
      );
  const alreadyFailing = compared?.sameFailure === true;
  if (alreadyFailing) keepCheck(persistence, run.id, task.id, { ...check, alreadyFailing });
  const leftovers = await pathsChangedSince(git, cwd, "HEAD").catch((error: unknown) => {
    logger.warn("could not list what the check left behind", { cwd, error });
    return [];
  });
  return { check, base: compared?.base ?? null, alreadyFailing, leftovers: new Set(leftovers) };
}

/** Puts a round's check on the task, in place of any earlier one for that round. */
function keepCheck(
  persistence: TeamPersistence,
  runId: string,
  taskId: string,
  check: TaskCheck,
): void {
  persistence.updateTask(runId, taskId, (current) => ({
    ...current,
    checks: [...(current.checks ?? []).filter((entry) => entry.round !== check.round), check],
  }));
}
