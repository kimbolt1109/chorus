import { join, resolve } from "node:path";

import {
  ConflictError,
  workerPreferences,
  type Project,
  type RpcResult,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { holdTestChanges, type HeldTestChange, type HelperChange } from "./heldTestChanges.js";
import { runIntegrationAgent, type IntegrationAgentDeps } from "./integrationAgent.js";
import { IntegrationCheck } from "./integrationCheck.js";
import type { TeamChecks } from "./teamChecks.js";
import { findUnresolvedConflicts, snapshotConflictedFiles } from "./teamConflictCheck.js";
import type { CheckCommandRunner } from "./teamPorts.js";
import { buildFixerPrompt, buildResolverPrompt, type CheckOutput } from "./teamPrompts.js";

export interface TeamIntegrationDeps extends IntegrationAgentDeps {
  checkRunner: CheckCommandRunner;
  worktreesDir: string;
  onNotice?: (runId: string, text: string) => void;
  /** Records why a run now waits for the owner: a helper weakened its tests. */
  onHeld?: (runId: string, reason: string) => void;
  /** Maximum fixer attempts when integration checks fail. Defaults to 2. */
  maxFixerAttempts?: number;
  logger?: Logger;
}

export type MergeTaskOutcome =
  /** `held`: why the owner must approve this merge, which a helper made by weakening tests. */
  { ok: true; commit: string; held?: string } | { ok: false; reason: string; conflicts: string[] };

const DEFAULT_MAX_FIXER_ATTEMPTS = 2;

/**
 * Owns the integration worktree for each team run: merges task branches (with conflict resolution),
 * runs post-merge check commands (with fixer retries), and finalizes the branch into main or a PR.
 */
export class TeamIntegration {
  private readonly maxFixerAttempts: number;
  private readonly logger: Logger;
  private readonly pendingWorktrees = new Map<string, Promise<string>>();
  private readonly checked: IntegrationCheck;

  constructor(private readonly deps: TeamIntegrationDeps) {
    this.maxFixerAttempts = deps.maxFixerAttempts ?? DEFAULT_MAX_FIXER_ATTEMPTS;
    this.logger = deps.logger ?? getLogger("teams.integration");
    this.checked = new IntegrationCheck({ ...deps, logger: this.logger });
  }

  integrationPath(runId: string): string {
    return join(this.deps.worktreesDir, `team-${runId}`, "integration");
  }

  async ensureIntegrationWorktree(run: TeamRun, projectPath: string): Promise<string> {
    const inFlight = this.pendingWorktrees.get(run.id);
    if (inFlight !== undefined) return inFlight;

    const task = this.doEnsureIntegrationWorktree(run, projectPath).finally(() => {
      if (this.pendingWorktrees.get(run.id) === task) {
        this.pendingWorktrees.delete(run.id);
      }
    });
    this.pendingWorktrees.set(run.id, task);
    return task;
  }

  async removeIntegrationWorktree(run: TeamRun, projectPath: string): Promise<void> {
    try {
      const existing = await this.deps.git.listWorktrees(projectPath);
      const expected = normalizeComparePath(this.integrationPath(run.id));
      const match = existing.find(
        (wt) =>
          (run.integrationBranch !== null && wt.branch === run.integrationBranch) ||
          normalizeComparePath(wt.path) === expected,
      );
      if (match === undefined) return;
      await this.deps.git.removeWorktree(projectPath, match.path);
    } catch (error) {
      this.logger.warn("failed to remove integration worktree", {
        runId: run.id,
        projectPath,
        error,
      });
    }
  }

  async abortDanglingMerge(run: TeamRun, projectPath: string): Promise<void> {
    if (run.integrationBranch === null) return;
    const existing = await this.deps.git.listWorktrees(projectPath);
    const match = existing.find((wt) => wt.branch === run.integrationBranch);
    if (match !== undefined) await this.safeAbortMerge(match.path);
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

    const worktreePath = await this.ensureIntegrationWorktree(run, project.path);
    // The commit the reviewers judged; the branch may have moved since.
    const merged = await this.deps.git.merge(
      worktreePath,
      task.reviewedCommit ?? task.branch,
      `team(${run.id}): merge ${task.planned.id} (${task.planned.title})`,
    );
    if (merged.ok) return merged;

    if (signal?.aborted === true) {
      await this.safeAbortMerge(worktreePath);
      return { ok: false, reason: "Merge cancelled", conflicts: merged.conflicts };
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

  /** Merges a task, then says so if the merge broke the check. Nothing is reverted. */
  async mergeAndCheck(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    checks: Pick<TeamChecks, "compareWithBase">,
    signal: AbortSignal,
  ): Promise<MergeTaskOutcome> {
    const merge = () => this.mergeTaskBranch(run, project, task, signal);
    const command = integrationCommand(run, project);
    if (command === null || task.branch === null || run.integrationBranch === null) return merge();
    const cwd = await this.ensureIntegrationWorktree(run, project.path);
    const taskId = task.planned.id;
    return this.checked.checkMerge({ run, project, taskId, cwd, command, checks, signal }, merge);
  }

  async runIntegrationChecks(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    signal?: AbortSignal,
  ): Promise<CheckOutput | null> {
    const command = integrationCommand(run, project);
    if (command === null) return null;

    const worktreePath = await this.ensureIntegrationWorktree(run, project.path);
    const check = (reuse = false) =>
      this.checked.run({ runId: run.id, cwd: worktreePath, command, signal }, { reuse });
    // The last merge was just checked on these files.
    let result = await check(true);
    if (result.passed || isSignalAborted(signal)) {
      return { command: result.command, passed: result.passed, tail: result.tail };
    }

    for (let attempt = 1; attempt <= this.maxFixerAttempts; attempt += 1) {
      if (isSignalAborted(signal)) break;
      this.deps.onNotice?.(
        run.id,
        `Integration check \`${command}\` failed (exit ${result.exitCode ?? "unknown"}). Spawning fixer attempt ${attempt}/${this.maxFixerAttempts}.`,
      );
      const before = (await this.deps.git.headCommit(worktreePath)) ?? "HEAD";
      const { outcome, author } = await runIntegrationAgent(this.deps, {
        run,
        project,
        taskId: null,
        role: "fixer",
        title: `Integration fixer #${attempt}`,
        worktreePath,
        prefs: [...run.options.routing.hard, ...run.options.routing.medium, run.options.conductor],
        prompt: buildFixerPrompt({
          goal: run.goal,
          tasks,
          checkOutput: { command: result.command, passed: false, tail: result.tail },
          exitCode: result.exitCode,
          attempt,
          maxAttempts: this.maxFixerAttempts,
        }),
        signal,
      });
      if (isSignalAborted(signal)) break;
      const held = await this.holdTestChanges({
        run,
        project,
        task: null,
        helper: "fixer",
        author,
        cwd: worktreePath,
        from: before,
        signal,
      });
      if (outcome.status === "completed") {
        await commitIfDirty(
          this.deps.git,
          worktreePath,
          `team(${run.id}): integration fix attempt ${attempt}`,
        );
      }
      await held?.secondOpinion();
      if (outcome.status !== "completed" || isSignalAborted(signal)) break;
      result = await check();
      if (result.passed) break;
    }

    return { command: result.command, passed: result.passed, tail: result.tail };
  }

  async finishRun(
    run: TeamRun,
    projectPath: string,
    action: "merge" | "pull_request" | "keep_branch",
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
      if (run.baseBranch !== null) {
        const { current } = await this.deps.git.branches(projectPath);
        if (current !== run.baseBranch) {
          throw new ConflictError(
            `Cannot merge "${run.integrationBranch}" into "${run.baseBranch}": repository is on "${current ?? "(detached HEAD)"}"`,
          );
        }
      }
      const merged = await this.deps.git.merge(
        projectPath,
        run.integrationBranch,
        `team(${run.id}): ${oneLine(run.goal, 72)}`,
      );
      if (!merged.ok) {
        await this.safeAbortMerge(projectPath);
        throw new ConflictError(
          `Merging "${run.integrationBranch}" into base branch conflicted on: ${merged.conflicts.join(", ")}`,
        );
      }
      await this.removeIntegrationWorktree(run, projectPath);
      return { commit: merged.commit, url: null };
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

  private async doEnsureIntegrationWorktree(run: TeamRun, projectPath: string): Promise<string> {
    if (run.baseRef === null || run.integrationBranch === null) {
      throw new ConflictError(`Team run "${run.id}" has no baseRef or integrationBranch`);
    }
    const existing = await this.deps.git.listWorktrees(projectPath);
    const match = existing.find((wt) => wt.branch === run.integrationBranch);
    if (match !== undefined) return match.path;
    const target = this.integrationPath(run.id);
    await this.deps.git.createWorktree(projectPath, {
      path: target,
      branch: run.integrationBranch,
      baseRef: run.baseRef,
    });
    return target;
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
    try {
      const beforeResolve = await this.deps.git.snapshot(worktreePath);
      const { outcome, author } = await runIntegrationAgent(this.deps, {
        run,
        project,
        taskId: task.id,
        role: "resolver",
        title: `Resolver: ${task.planned.title}`,
        worktreePath,
        prefs: [
          ...workerPreferences(run.options.routing, task.planned),
          ...run.options.routing.hard,
          ...(task.assignee ? [task.assignee] : []),
          run.options.conductor,
        ],
        prompt: buildResolverPrompt({
          task: task.planned,
          taskBranch: input.taskBranch,
          integrationBranch: input.integrationBranch,
          conflicts,
        }),
        signal: input.signal,
      });
      if (outcome.status !== "completed") {
        await this.safeAbortMerge(worktreePath);
        return {
          ok: false,
          reason: `Conflict resolver ${outcome.status}: ${outcome.failure?.message ?? conflicts.join(", ")}`,
          conflicts,
        };
      }
      const remaining = await findUnresolvedConflicts(
        worktreePath,
        this.deps.git,
        conflicts,
        beforeSnapshots,
      );
      if (remaining.length > 0) {
        await this.safeAbortMerge(worktreePath);
        return {
          ok: false,
          reason: `Merge conflicts remained unresolved in: ${remaining.join(", ")}`,
          conflicts: remaining,
        };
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
      const commit = await this.deps.git.commitAll(
        worktreePath,
        `team(${run.id}): resolve merge for ${task.planned.id}`,
      );
      if (held === null) return { ok: true, commit };
      await held.secondOpinion();
      return { ok: true, commit, held: held.reason };
    } catch (error) {
      await this.safeAbortMerge(worktreePath);
      return {
        ok: false,
        reason: `Conflict resolution failed: ${describeError(error)}`,
        conflicts,
      };
    }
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

async function commitIfDirty(git: WorkspaceGit, cwd: string, message: string): Promise<void> {
  try {
    await git.commitAll(cwd, message);
  } catch (error) {
    if (error instanceof ConflictError) return;
    throw error;
  }
}

function normalizeComparePath(filePath: string): string {
  const normalized = resolve(filePath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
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
