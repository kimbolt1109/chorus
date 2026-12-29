import {
  ConflictError,
  workerPreferences,
  type CheckOutput,
  type Project,
  type RpcResult,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { FolderRestores } from "@/domain/threads/folderRestores.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { runLoadsEnvFile, settingsChangedReason } from "./agentSettings.js";
import { checkOutputOf, FULL_CHECK_CHARS } from "./checkOutputs.js";
import { runFixerTurn } from "./fixerTurn.js";
import type { FolderSettings } from "./folderSettings.js";
import { holdTestChanges, type HeldTestChange, type HelperChange } from "./heldTestChanges.js";
import { HelperTurns, type TurnStarts } from "./helperTurns.js";
import { runIntegrationAgent, type IntegrationAgentDeps } from "./integrationAgent.js";
import { IntegrationCheck } from "./integrationCheck.js";
import { IntegrationFolder } from "./integrationFolder.js";
import type { MergeBlames } from "./mergeBlames.js";
import { mergeIntoProject } from "./mergeIntoProject.js";
import { ProjectQueue } from "./projectQueue.js";
import { nameFiles } from "./taskFolders.js";
import type { TeamChecks } from "./teamChecks.js";
import { findUnresolvedConflicts, snapshotConflictedFiles } from "./teamConflictCheck.js";
import type { CheckCommandRunner } from "./teamPorts.js";
import { buildResolverPrompt, type FixerAttempt } from "./teamPrompts.js";
import { commitIfDirty } from "./teamSessionPool.js";
import type { Sleep } from "./transientRetry.js";

export interface TeamIntegrationDeps extends IntegrationAgentDeps {
  checkRunner: CheckCommandRunner;
  folderSettings: FolderSettings;
  worktreesDir: string;
  /** Turns that would begin in a folder wait while its files are put back. */
  restores: Pick<FolderRestores, "run">;
  onNotice?: (runId: string, text: string) => void;
  /** Records why a run now waits for the owner: a helper weakened its tests. */
  onHeld?: (runId: string, reason: string) => void;
  /** Where the start of a helper's turn is noted, so that a restart can undo it. */
  turnStarts?: TurnStarts;
  /** Which merges broke the check. Kept on the run, so that a restart still knows. */
  blames?: MergeBlames;
  /** Maximum fixer attempts when integration checks fail. Defaults to 2. */
  maxFixerAttempts?: number;
  /** The wait before files that could not be put back are tried again; omitted means a real timer. */
  sleep?: Sleep;
  logger?: Logger;
}

export interface MergedTask {
  ok: true;
  commit: string;
  /** Why the owner must approve this merge, which a helper made by weakening tests. */
  held?: string;
}

export interface UnmergedTask {
  ok: false;
  reason: string;
  conflicts: string[];
  /** A resolver finished its turn and the conflict is still there. */
  isUnresolved?: true;
}

export type MergeTaskOutcome = MergedTask | UnmergedTask;

type FinishAction = "merge" | "pull_request" | "keep_branch";

const DEFAULT_MAX_FIXER_ATTEMPTS = 2;

/**
 * Works in the integration folder of each team run: merges task branches (with conflict resolution),
 * runs post-merge check commands (with fixer retries), and finalizes the branch into main or a PR.
 */
export class TeamIntegration {
  private readonly maxFixerAttempts: number;
  private readonly logger: Logger;
  private readonly folder: IntegrationFolder;
  private readonly finishes = new ProjectQueue();
  private readonly checked: IntegrationCheck;
  private readonly turns: HelperTurns;

  constructor(private readonly deps: TeamIntegrationDeps) {
    this.maxFixerAttempts = deps.maxFixerAttempts ?? DEFAULT_MAX_FIXER_ATTEMPTS;
    this.logger = deps.logger ?? getLogger("teams.integration");
    this.folder = new IntegrationFolder({
      ...deps,
      isTurnUnderWay: (runId) => this.turns.isUnderWay(runId),
      logger: this.logger,
    });
    this.checked = new IntegrationCheck({ ...deps, logger: this.logger });
    this.turns = new HelperTurns({
      ...deps,
      starts: deps.turnStarts,
      isOwnFolder: (runId, path) => this.folder.isOwn(runId, path),
      ensureFolder: (run, projectPath) => this.folder.ensure(run, projectPath),
    });
  }

  integrationPath(runId: string): string {
    return this.folder.defaultPath(runId);
  }

  /** Whether `path` is the integration folder Uriel made for a run, and nobody else's. */
  isIntegrationFolder(runId: string, path: string): boolean {
    return this.folder.isOwn(runId, path);
  }

  ensureIntegrationWorktree(run: TeamRun, projectPath: string): Promise<string> {
    return this.folder.ensure(run, projectPath);
  }

  /** The run's integration folder, or null when it has none on the disk now. */
  existingWorktree(run: TeamRun, projectPath: string): Promise<string | null> {
    return this.folder.existing(run, projectPath);
  }

  removeIntegrationWorktree(run: TeamRun, projectPath: string): Promise<void> {
    return this.folder.remove(run, projectPath);
  }

  /** Throws, saying where, when the owner has the run's branch checked out in a folder of theirs. */
  assertBranchFree(run: TeamRun, projectPath: string): Promise<void> {
    return this.folder.assertBranchFree(run, projectPath);
  }

  /**
   * Whether the run's branch holds work that can be finished, whatever became of the tasks it came
   * from: a new plan makes a merged task pending again when it changes it.
   */
  async hasMergedWork(run: TeamRun, projectPath: string): Promise<boolean> {
    const { baseRef, integrationBranch } = run;
    if (baseRef === null || integrationBranch === null) return false;
    const { git } = this.deps;
    // What a helper left unexamined is taken out again.
    const tip = run.unexaminedFrom ?? integrationBranch;
    return (
      (await git.isAncestor(projectPath, baseRef, tip)) &&
      !(await git.isAncestor(projectPath, tip, baseRef))
    );
  }

  async abortDanglingMerge(run: TeamRun, projectPath: string): Promise<void> {
    if (run.integrationBranch === null) return;
    await this.turns.discard(run, projectPath);
    const path = await this.folder.existing(run, projectPath);
    if (path !== null) await this.safeAbortMerge(path);
  }

  async mergeTaskBranch(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    signal?: AbortSignal,
  ): Promise<MergeTaskOutcome> {
    if (task.branch === null) {
      return { ok: false, reason: `Task "${task.id}" has no branch to merge`, conflicts: [] };
    }
    if (run.integrationBranch === null) {
      return { ok: false, reason: `Team run "${run.id}" has no integration branch`, conflicts: [] };
    }

    await this.turns.discard(run, project.path);
    let worktreePath = await this.ensureIntegrationWorktree(run, project.path);
    // The commit the reviewers judged; the branch may have moved since.
    const commit = task.reviewedCommit ?? task.branch;
    const message = `team(${run.id}): merge ${task.planned.id} (${task.planned.title})`;
    let merged = await this.deps.git.merge(worktreePath, commit, message);
    if (merged.ok) return merged;

    if (signal?.aborted === true) {
      await this.safeAbortMerge(worktreePath);
      return { ok: false, reason: "Merge cancelled", conflicts: merged.conflicts };
    }

    const remade = await this.remadeForHelper(run, project.path, worktreePath);
    if (remade !== null) {
      worktreePath = remade;
      merged = await this.deps.git.merge(worktreePath, commit, message);
      if (merged.ok) return merged;
    }
    return this.resolveConflict({
      run,
      project,
      task,
      taskBranch: task.branch,
      integrationBranch: run.integrationBranch,
      worktreePath,
      conflicts: merged.conflicts,
      signal,
    });
  }

  /**
   * Merges a task, then says so if the merge broke the check. Nothing is reverted. `onMerged` runs
   * between the two, so that nobody waits for the check who only needs the merged files.
   */
  async mergeAndCheck(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    checks: Pick<TeamChecks, "compareWithBase">,
    signal: AbortSignal,
    onMerged?: (merged: MergedTask) => Promise<void>,
  ): Promise<MergeTaskOutcome> {
    const merge = async () => {
      const outcome = await this.mergeTaskBranch(run, project, task, signal);
      if (outcome.ok && !signal.aborted) await onMerged?.(outcome);
      return outcome;
    };
    const command = integrationCommand(run, project);
    if (command === null || task.branch === null || run.integrationBranch === null) return merge();
    // Before the merge's starting point is noted.
    await this.turns.discard(run, project.path);
    const cwd = await this.ensureIntegrationWorktree(run, project.path);
    await this.checked.settle(cwd);
    const taskId = task.planned.id;
    return this.checked.checkMerge({ run, project, taskId, cwd, command, checks, signal }, merge);
  }

  async runIntegrationChecks(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    signal?: AbortSignal,
  ): Promise<CheckOutput | null> {
    await this.turns.discard(run, project.path);
    const command = integrationCommand(run, project);
    if (command === null) return null;

    let worktreePath = await this.ensureIntegrationWorktree(run, project.path);
    let result = await this.checked.runFinal({
      runId: run.id,
      cwd: worktreePath,
      command,
      signal,
    });
    if (result.passed || isSignalAborted(signal)) {
      return checkOutputOf(result, FULL_CHECK_CHARS, [worktreePath]);
    }

    let previous: FixerAttempt | null = null;
    for (let attempt = 1; attempt <= this.maxFixerAttempts; attempt += 1) {
      if (isSignalAborted(signal)) break;
      await this.checked.settle(worktreePath);
      this.deps.onNotice?.(
        run.id,
        `Integration check \`${command}\` failed (exit ${result.exitCode ?? "unknown"}). Spawning fixer attempt ${attempt}/${this.maxFixerAttempts}.`,
      );
      worktreePath = (await this.remadeForHelper(run, project.path, worktreePath)) ?? worktreePath;
      const { outcome, held, reply } = await runFixerTurn(
        {
          ...this.deps,
          turns: this.turns,
          holdTestChanges: (change) => this.holdTestChanges(change),
          isOnRunBranch: async (cwd, from) =>
            run.integrationBranch !== null &&
            (await this.mergedHead(run, cwd, run.integrationBranch, [from])) !== null,
        },
        {
          run,
          project,
          tasks,
          brokenBy: this.checked.brokenBy(run.id),
          previous,
          failed: result,
          attempt,
          maxAttempts: this.maxFixerAttempts,
          cwd: worktreePath,
          signal,
        },
      );
      if (isSignalAborted(signal)) break;
      await held?.secondOpinion();
      if (isSignalAborted(signal)) break;
      const hasChangedSettings = outcome === "settings";
      if (hasChangedSettings) {
        worktreePath = await this.folder.remake(run, project.path);
      }
      // A fixer that did not finish changed nothing, but the failure may not come back.
      result = await this.checked.run({ runId: run.id, cwd: worktreePath, command, signal });
      if (outcome === "unfinished" || result.passed) break;
      previous = { attempt, isKept: outcome === "kept", hasChangedSettings, reply };
    }

    return checkOutputOf(result, FULL_CHECK_CHARS, [worktreePath]);
  }

  /** Two runs of one project never finish at the same time: both would write in its checkout. */
  finishRun(
    run: TeamRun,
    projectPath: string,
    action: FinishAction,
  ): Promise<RpcResult<"teams.finish">> {
    return this.finishes.run(projectPath, () => this.doFinishRun(run, projectPath, action));
  }

  private async doFinishRun(
    run: TeamRun,
    projectPath: string,
    action: FinishAction,
  ): Promise<RpcResult<"teams.finish">> {
    if (run.integrationBranch === null) {
      throw new ConflictError(`Team run "${run.id}" has no integration branch`);
    }

    if (action === "keep_branch") {
      const worktreePath = await this.ensureIntegrationWorktree(run, projectPath);
      const commit = await this.deps.git.headCommit(worktreePath);
      await this.removeIntegrationWorktree(run, projectPath);
      return { commit, url: null };
    }

    if (action === "merge") {
      const message = `team(${run.id}): ${oneLine(run.goal, 72)}`;
      const { git } = this.deps;
      const branch = run.integrationBranch;
      const commit = await mergeIntoProject(git, run, branch, projectPath, message);
      await this.removeIntegrationWorktree(run, projectPath);
      return { commit, url: null };
    }

    const worktreePath = await this.ensureIntegrationWorktree(run, projectPath);
    await this.deps.git.push(worktreePath);
    const commit = await this.deps.git.headCommit(worktreePath);
    const pr = await this.deps.git.openPullRequest(worktreePath, {
      title: oneLine(run.goal, 100),
      body: run.summary ?? run.goal,
      draft: false,
      base: run.baseBranch ?? undefined,
    });
    await this.removeIntegrationWorktree(run, projectPath);
    return { commit, url: pr.url };
  }

  private async resolveConflict(input: {
    run: TeamRun;
    project: Project;
    task: TeamTask;
    taskBranch: string;
    integrationBranch: string;
    worktreePath: string;
    conflicts: string[];
    signal?: AbortSignal;
  }): Promise<MergeTaskOutcome> {
    const { run, project, task, worktreePath, conflicts } = input;
    this.deps.onNotice?.(
      run.id,
      `Merge conflict on task "${task.planned.id}" (${conflicts.join(", ")}). Spawning resolver.`,
    );
    const beforeSnapshots = await snapshotConflictedFiles(worktreePath, conflicts);
    // A resolve that fails takes its change with it, and then the merge.
    const giveUp = async (reason: string, left: string[]): Promise<UnmergedTask> => {
      try {
        await this.turns.discard(run, project.path);
      } finally {
        await this.safeAbortMerge(worktreePath);
      }
      return { ok: false, reason, conflicts: left };
    };
    try {
      const beforeResolve = await this.deps.git.snapshot(worktreePath);
      const before = await this.turns.begin(run.id, worktreePath);
      const { outcome, author, settings, refused } = await runIntegrationAgent(this.deps, {
        run,
        project,
        taskId: task.id,
        role: "resolver",
        title: `Resolver: ${task.planned.title}`,
        worktreePath,
        from: beforeResolve,
        prefs: [
          // The owner may have picked another account since the last try.
          ...(task.mergeGap === true && task.assignee !== null ? [task.assignee] : []),
          ...workerPreferences(run.options.routing, task.planned),
          ...run.options.routing.hard,
          ...(task.assignee ? [task.assignee] : []),
          run.options.conductor,
        ],
        prompt: buildResolverPrompt({
          goal: run.goal,
          task: task.planned,
          taskBranch: input.taskBranch,
          integrationBranch: input.integrationBranch,
          conflicts,
        }),
        signal: input.signal,
      });
      if (settings.length > 0) {
        const failed = await giveUp(
          `The conflict resolver changed agent settings (${nameFiles(settings)}), which nobody has read, so its merge was not kept`,
          conflicts,
        );
        await this.folder.remake(run, project.path);
        return failed;
      }
      if (refused.length > 0) {
        const why = settingsChangedReason(refused, "integration folder");
        return await giveUp(`${why}, so the conflict resolver was not started`, conflicts);
      }
      if (outcome.status !== "completed") {
        const why = outcome.failure?.message ?? conflicts.join(", ");
        return await giveUp(`Conflict resolver ${outcome.status}: ${why}`, conflicts);
      }
      const remaining = await findUnresolvedConflicts(
        worktreePath,
        this.deps.git,
        conflicts,
        beforeSnapshots,
      );
      if (remaining.length > 0) {
        const reason = `Merge conflicts remained unresolved in: ${remaining.join(", ")}`;
        return { ...(await giveUp(reason, remaining)), isUnresolved: true };
      }
      const held = await this.holdTestChanges({
        run,
        project,
        task: { id: task.id, plannedId: task.planned.id },
        helper: "resolver",
        author,
        cwd: worktreePath,
        from: beforeResolve,
        signal: input.signal,
      });
      const message = `team(${run.id}): resolve merge for ${task.planned.id}`;
      // Told not to, many agents still commit, and then there may be nothing left to commit.
      await commitIfDirty(this.deps.git, worktreePath, message);
      const commit = await this.mergedHead(run, worktreePath, input.integrationBranch, [
        before,
        task.reviewedCommit ?? input.taskBranch,
      ]);
      if (commit === null) {
        const reason = "The conflict resolver did not merge the task into the run";
        return { ...(await giveUp(reason, conflicts)), isUnresolved: true };
      }
      this.turns.keep(run.id);
      if (held === null) return { ok: true, commit };
      await held.secondOpinion();
      return { ok: true, commit, held: held.reason };
    } catch (error) {
      return giveUp(`Conflict resolution failed: ${describeError(error)}`, conflicts);
    }
  }

  /**
   * The commit in the folder when it is the tip of `branch` and holds all of `parts`, else null. The
   * folder is on the branch afterwards.
   */
  private async mergedHead(
    run: TeamRun,
    cwd: string,
    branch: string,
    parts: readonly string[],
  ): Promise<string | null> {
    const { git } = this.deps;
    const isTip =
      (await git.isAncestor(cwd, "HEAD", branch)) && (await git.isAncestor(cwd, branch, "HEAD"));
    if (!isTip) return null;
    for (const part of parts) {
      if (!(await git.isAncestor(cwd, part, "HEAD"))) return null;
    }
    await this.folder.putOnBranch(run, cwd);
    return git.headCommit(cwd);
  }

  /** The folder made again when agent settings left in it would keep a helper out; else null. */
  private remadeForHelper(run: TeamRun, projectPath: string, cwd: string): Promise<string | null> {
    const envFile = runLoadsEnvFile(this.deps.providers, run, null);
    return this.folder.withoutLeftSettings(run, projectPath, cwd, envFile);
  }

  private holdTestChanges(change: HelperChange): Promise<HeldTestChange | null> {
    return holdTestChanges({ ...this.deps, logger: this.logger }, change);
  }

  private async safeAbortMerge(cwd: string): Promise<void> {
    try {
      await this.deps.git.abortMerge(cwd);
    } catch {
      // Already clean or aborted.
    }
  }
}

/** The check command of a run; null when it has none. */
function integrationCommand(run: TeamRun, project: Project): string | null {
  const command = (run.options.checkCommand ?? project.checkCommand ?? "").trim();
  return command === "" ? null : command;
}

function oneLine(text: string, maxLength: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= maxLength ? clean : `${clean.slice(0, maxLength - 1)}…`;
}

function isSignalAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
