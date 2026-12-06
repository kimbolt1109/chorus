import { join } from "node:path";

import {
  clampPermissionMode,
  ConflictError,
  pickAssignee,
  type McpServerSpec,
  type ModelRef,
  type Project,
  type RpcResult,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { buildRoutingContext } from "./teamPersistence.js";
import type { CheckCommandRunner } from "./teamPorts.js";
import { buildFixerPrompt, buildResolverPrompt, type CheckOutput } from "./teamPrompts.js";

export interface TeamIntegrationDeps {
  git: WorkspaceGit;
  threads: ThreadServicePort;
  checkRunner: CheckCommandRunner;
  providers: ProviderRegistryPort;
  worktreesDir: string;
  prepareAgentMcp?: (binding: {
    runId: string;
    taskId: string | null;
    threadId: string;
    role: "resolver" | "fixer";
    label: string;
  }) => { mcpServers?: McpServerSpec[]; revoke: () => void };
  onNotice?: (runId: string, text: string) => void;
  /** Maximum fixer attempts when integration checks fail. Defaults to 2. */
  maxFixerAttempts?: number;
}

export type MergeTaskOutcome =
  { ok: true; commit: string } | { ok: false; reason: string; conflicts: string[] };

const DEFAULT_MAX_FIXER_ATTEMPTS = 2;
const CONFLICT_MARKER_LINE = /^\+(?:<{7}(?: |$)|={7}$|>{7}(?: |$))/m;

/**
 * Owns the integration worktree for each team run: merges task branches (with conflict resolution),
 * runs post-merge check commands (with fixer retries), and finalizes the branch into main or a PR.
 */
export class TeamIntegration {
  private readonly maxFixerAttempts: number;

  constructor(private readonly deps: TeamIntegrationDeps) {
    this.maxFixerAttempts = deps.maxFixerAttempts ?? DEFAULT_MAX_FIXER_ATTEMPTS;
  }

  integrationPath(runId: string): string {
    return join(this.deps.worktreesDir, `team-${runId}`, "integration");
  }

  async ensureIntegrationWorktree(run: TeamRun, projectPath: string): Promise<string> {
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
    const merged = await this.deps.git.merge(
      worktreePath,
      task.branch,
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

  async runIntegrationChecks(
    run: TeamRun,
    project: Project,
    tasks: readonly TeamTask[],
    signal?: AbortSignal,
  ): Promise<CheckOutput | null> {
    const command = run.options.checkCommand ?? project.checkCommand;
    if (command === null || command.trim() === "") return null;

    const worktreePath = await this.ensureIntegrationWorktree(run, project.path);
    let result = await this.deps.checkRunner.run(worktreePath, command, signal);
    if (result.passed || isSignalAborted(signal)) {
      return { command: result.command, passed: result.passed, tail: result.tail };
    }

    for (let attempt = 1; attempt <= this.maxFixerAttempts; attempt += 1) {
      if (isSignalAborted(signal)) break;
      this.deps.onNotice?.(
        run.id,
        `Integration check \`${command}\` failed (exit ${result.exitCode ?? "unknown"}). Spawning fixer attempt ${attempt}/${this.maxFixerAttempts}.`,
      );
      const outcome = await this.runIntegrationAgent({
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
      if (outcome.status !== "completed" || isSignalAborted(signal)) break;
      await commitIfDirty(
        this.deps.git,
        worktreePath,
        `team(${run.id}): integration fix attempt ${attempt}`,
      );
      result = await this.deps.checkRunner.run(worktreePath, command, signal);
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
    const worktreePath = await this.ensureIntegrationWorktree(run, projectPath);

    if (action === "keep_branch") {
      return { commit: await this.deps.git.headCommit(worktreePath), url: null };
    }

    if (action === "merge") {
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
      return { commit: merged.commit, url: null };
    }

    await this.deps.git.push(worktreePath);
    const commit = await this.deps.git.headCommit(worktreePath);
    const pr = await this.deps.git.openPullRequest(worktreePath, {
      title: oneLine(run.goal, 100),
      body: run.summary ?? run.goal,
      draft: false,
      base: run.baseBranch ?? undefined,
    });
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
    const head = (await this.deps.git.headCommit(worktreePath)) ?? run.baseRef ?? "HEAD";
    try {
      const outcome = await this.runIntegrationAgent({
        run,
        project,
        taskId: task.id,
        role: "resolver",
        title: `Resolver: ${task.planned.title}`,
        worktreePath,
        prefs: [
          ...run.options.routing[task.planned.difficulty],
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

      const remaining = await this.findUnresolvedConflicts(worktreePath, head, conflicts);
      if (remaining.length > 0) {
        await this.safeAbortMerge(worktreePath);
        return {
          ok: false,
          reason: `Merge conflicts remained unresolved in: ${remaining.join(", ")}`,
          conflicts: remaining,
        };
      }

      const commit = await this.deps.git.commitAll(
        worktreePath,
        `team(${run.id}): resolve merge for ${task.planned.id}`,
      );
      return { ok: true, commit };
    } catch (error) {
      await this.safeAbortMerge(worktreePath);
      return {
        ok: false,
        reason: `Conflict resolution failed: ${describeError(error)}`,
        conflicts,
      };
    }
  }

  private async runIntegrationAgent(input: {
    run: TeamRun;
    project: Project;
    taskId: string | null;
    role: "resolver" | "fixer";
    title: string;
    worktreePath: string;
    prefs: readonly ModelRef[];
    prompt: string;
    signal?: AbortSignal;
  }): Promise<TeamTurnOutcome> {
    const modelRef = this.pickHelperModel(input.run, input.prefs);
    const head =
      (await this.deps.git.headCommit(input.worktreePath)) ?? input.run.baseRef ?? "HEAD";
    const thread = this.deps.threads.createTeamThread({
      projectId: input.project.id,
      profileId: modelRef.profileId,
      model: { model: modelRef.model, effort: modelRef.effort },
      mode: clampPermissionMode("full", input.project.defaultMode),
      title: input.title,
      worktree: {
        path: input.worktreePath,
        branch: input.run.integrationBranch ?? "HEAD",
        baseRef: head,
      },
      team: { runId: input.run.id, taskId: input.taskId, role: input.role },
    });
    const mcp = this.deps.prepareAgentMcp?.({
      runId: input.run.id,
      taskId: input.taskId,
      threadId: thread.id,
      role: input.role,
      label: thread.title,
    });
    try {
      return await this.deps.threads.runTeamTurn(
        thread.id,
        { text: input.prompt, attachments: [] },
        { mcpServers: mcp?.mcpServers, signal: input.signal },
      );
    } finally {
      mcp?.revoke();
      await this.deps.threads.closeThreadSession(thread.id).catch(() => undefined);
    }
  }

  private pickHelperModel(run: TeamRun, prefs: readonly ModelRef[]): ModelRef {
    const routing = buildRoutingContext(
      this.deps.providers.listEntries(),
      {},
      run.options.usageCutoffPercent,
    );
    return pickAssignee([...prefs], routing) ?? prefs[0] ?? run.options.conductor;
  }

  private async findUnresolvedConflicts(
    worktreePath: string,
    headRef: string,
    conflicts: readonly string[],
  ): Promise<string[]> {
    const conflictSet = new Set(conflicts);
    const [status, diff] = await Promise.all([
      this.deps.git.status(worktreePath),
      this.deps.git.diff(worktreePath, headRef, "worktree"),
    ]);
    const stillUnmerged = new Set(
      status.files.filter((file) => file.status === "conflicted").map((file) => file.path),
    );
    const unresolved: string[] = [];
    for (const file of diff.files) {
      if (!conflictSet.has(file.path) && !stillUnmerged.has(file.path)) continue;
      if (file.binary && stillUnmerged.has(file.path)) {
        unresolved.push(file.path);
        continue;
      }
      if (CONFLICT_MARKER_LINE.test(file.patch)) unresolved.push(file.path);
    }
    return unresolved;
  }

  private async safeAbortMerge(cwd: string): Promise<void> {
    try {
      await this.deps.git.abortMerge(cwd);
    } catch {
      // Already clean or aborted.
    }
  }
}

async function commitIfDirty(git: WorkspaceGit, cwd: string, message: string): Promise<void> {
  try {
    await git.commitAll(cwd, message);
  } catch (error) {
    if (error instanceof ConflictError) return;
    throw error;
  }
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
