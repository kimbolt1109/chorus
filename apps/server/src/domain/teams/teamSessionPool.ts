import { basename, dirname, join, resolve } from "node:path";

import {
  ConflictError,
  UnsupportedError,
  type EscalationCode,
  type McpServerSpec,
  type ModelRef,
  type PermissionMode,
  type Project,
  type TeamRole,
  type TeamRun,
  type TeamTask,
  type Thread,
} from "@chorus/core";

import { branchNameFor } from "@/domain/git/branchNames.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { AgentSeats, type SeatRole } from "./agentSeats.js";
import { runLoadsEnvFile } from "./agentSettings.js";
import { continueKeptBranch } from "./keptBranch.js";
import { mergedWorkFor, type MergedWork } from "./mergedWork.js";
import { cleanupThreadWorktrees, removeTaskFolders, removeWorktreeSafely } from "./taskFolders.js";
import type { TeamBridge } from "./teamBridge.js";
import type { TeamIntegration } from "./teamIntegration.js";
import type { ActiveRoleCounts, TeamPersistence } from "./teamPersistence.js";

/** Starts the name of the folder a base check runs in, inside the run's worktree folder. */
export const BASELINE_PREFIX = "baseline-";

export interface TeamSessionPoolDeps {
  runId: string;
  store: Store;
  persistence: TeamPersistence;
  providers: ProviderRegistryPort;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  worktreesDir: string;
  bridgeBaseUrl: () => string | null;
  /** Whether one more agent may open a session on the account now; omitted means always. */
  hasRoom?: (profileId: string) => boolean;
  /** An agent that waits long gave up its place. */
  onSeatLeft?: () => void;
  logger?: Logger;
}

/**
 * Shared live execution state for one TeamRunDriver: active session counts per role/profile,
 * per-thread MCP tokens, tracked background promises, and worker worktree helpers.
 */
export class TeamSessionPool {
  readonly active: ActiveRoleCounts = { workers: {}, reviewers: {}, judges: {}, merging: false };
  readonly seats: AgentSeats;
  private readonly reserved: Record<string, number> = {};
  private readonly threadTokens = new Map<string, string>();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly logger: Logger;

  constructor(private readonly deps: TeamSessionPoolDeps) {
    this.logger = deps.logger ?? getLogger("teams.pool");
    this.seats = new AgentSeats({
      count: (role, profileId, by) =>
        by === 1 ? this.increment(role, profileId) : this.decrement(role, profileId),
      hasRoom: deps.hasRoom ?? (() => true),
      onLeft: () => deps.onSeatLeft?.(),
    });
  }

  conductorMode(profileId: string, ceiling: PermissionMode): PermissionMode {
    const mode = this.readOnlyModeFor(profileId, ceiling);
    if (mode === null) throw new UnsupportedError("Conductor permissions", profileId);
    return mode;
  }

  /** The most read-only mode this agent's CLI enforces without passing `ceiling`, if it has one. */
  readOnlyModeFor(profileId: string, ceiling: PermissionMode): PermissionMode | null {
    const modes = this.deps.providers.getEntry(profileId)?.capabilities.permissionModes ?? [];
    if (modes.includes("plan")) return "plan";
    return ceiling !== "plan" && modes.includes("ask") ? "ask" : null;
  }

  /** Whether this agent's CLI loads a project .env, which another agent may have written. */
  readsProjectEnvFile(profileId: string): boolean {
    return this.deps.providers.getEntry(profileId)?.capabilities.readsProjectEnvFile === true;
  }

  /** Whether any agent that this run may open for the task does. */
  runLoadsEnvFile(run: TeamRun, task: TeamTask): boolean {
    return runLoadsEnvFile(this.deps.providers, run, task);
  }

  /** Sessions this run has on each account, with those reserved for later. */
  activeSessionsByProfile(): Record<string, number> {
    const { workers, reviewers, judges } = this.active;
    const total: Record<string, number> = {};
    for (const bucket of [workers, reviewers, judges, this.reserved]) {
      for (const [profileId, count] of Object.entries(bucket)) {
        if (count > 0) total[profileId] = (total[profileId] ?? 0) + count;
      }
    }
    return total;
  }

  snapshotActive(): ActiveRoleCounts {
    return {
      workers: { ...this.active.workers },
      reviewers: { ...this.active.reviewers },
      judges: { ...this.active.judges },
      merging: this.active.merging,
      checkingReview: this.active.checkingReview === true,
    };
  }

  increment(role: SeatRole, profileId: string): void {
    this.active[role][profileId] = (this.active[role][profileId] ?? 0) + 1;
  }

  decrement(role: SeatRole, profileId: string): void {
    const next = (this.active[role][profileId] ?? 0) - 1;
    if (next <= 0) delete this.active[role][profileId];
    else this.active[role][profileId] = next;
  }

  /**
   * Keeps a session of the account for an agent that starts later. It takes none of the run's
   * slots until then. Returns what gives it up again.
   */
  reserve(profileId: string): () => void {
    this.reserved[profileId] = (this.reserved[profileId] ?? 0) + 1;
    let isHeld = true;
    return () => {
      if (isHeld) this.reserved[profileId] = (this.reserved[profileId] ?? 1) - 1;
      isHeld = false;
    };
  }

  mcpForThread(binding: {
    runId: string;
    taskId: string | null;
    threadId: string;
    role: TeamRole;
    label: string;
  }): { token: string; mcpServers?: McpServerSpec[] } {
    let token = this.threadTokens.get(binding.threadId);
    if (token === undefined) {
      token = this.deps.bridge.mintToken(binding);
      this.threadTokens.set(binding.threadId, token);
    }
    const baseUrl = this.deps.bridgeBaseUrl();
    if (baseUrl === null) return { token };
    return {
      token,
      mcpServers: [{ name: "chorus-team", transport: "http", url: `${baseUrl}/mcp/team/${token}` }],
    };
  }

  openAgentThread(input: {
    runId: string;
    projectId: string;
    taskId: string | null;
    role: TeamRole;
    title: string;
    modelRef: ModelRef;
    mode: PermissionMode;
    worktree: { path: string; branch: string; baseRef: string } | null;
  }): { thread: Thread; token: string; mcpServers?: McpServerSpec[] } {
    const thread = this.deps.threads.createTeamThread({
      projectId: input.projectId,
      profileId: input.modelRef.profileId,
      model: { model: input.modelRef.model, effort: input.modelRef.effort },
      mode: input.mode,
      title: input.title,
      worktree: input.worktree,
      team: { runId: input.runId, taskId: input.taskId, role: input.role },
    });
    const mcp = this.mcpForThread({
      runId: input.runId,
      taskId: input.taskId,
      threadId: thread.id,
      role: input.role,
      label: thread.title,
    });
    this.deps.bridge.clearSubmittedResult(mcp.token);
    return { thread, ...mcp };
  }

  async interruptRunThreads(runId: string, projectId: string): Promise<void> {
    const threads = this.deps.store
      .listThreads({ projectId, includeArchived: true })
      .filter((thread) => thread.team?.runId === runId);
    await Promise.all(
      threads.map((thread) =>
        this.deps.threads.interrupt({ threadId: thread.id }).catch(() => undefined),
      ),
    );
  }

  /**
   * Puts a worker's process to rest while its work is reviewed: the thread and its bridge token
   * stay, so a send-back reopens the same thread with resume.
   */
  async restThread(threadId: string): Promise<void> {
    await this.deps.threads.restThreadSession(threadId).catch(() => undefined);
  }

  async closeThread(threadId: string): Promise<void> {
    const token = this.threadTokens.get(threadId);
    if (token !== undefined) {
      this.threadTokens.delete(threadId);
      this.deps.bridge.revokeToken(token);
    }
    await this.deps.threads.closeThreadSession(threadId).catch(() => undefined);
  }

  async closeAllThreads(): Promise<void> {
    await Promise.all([...this.threadTokens.keys()].map((id) => this.closeThread(id)));
  }

  track(promise: Promise<void>): void {
    const wrapped = promise.catch(() => undefined);
    this.inFlight.add(wrapped);
    void wrapped.finally(() => {
      this.inFlight.delete(wrapped);
    });
  }

  async waitForIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  async createWorkerWorktree(
    run: TeamRun,
    project: Project,
    task: TeamTask,
    dirSuffix: string,
    branchTag: string,
    options: { existingBranch?: string } = {},
  ): Promise<{ path: string; branch: string; baseRef: string; continued?: true }> {
    const integrationPath = await this.deps.integration.ensureIntegrationWorktree(
      run,
      project.path,
    );
    const head = await this.tipFor(run, integrationPath);
    const uid = this.worktreeUid();
    const wtPath = join(
      this.deps.worktreesDir,
      `team-${run.id}`,
      `${task.planned.id}-${dirSuffix}-${uid}`,
    );
    if (options.existingBranch !== undefined) {
      await this.deps.git.createWorktree(project.path, {
        path: wtPath,
        branch: options.existingBranch,
        baseRef: options.existingBranch,
        existingBranch: true,
      });
      return {
        path: wtPath,
        branch: options.existingBranch,
        baseRef: task.pipeline?.baseRef ?? head,
      };
    }
    const branch = branchNameFor("task", `${task.planned.id}${branchTag}`, uid);
    // A retried task carries on from the branch its failed attempt left.
    const kept = await continueKeptBranch(
      { git: this.deps.git, logger: this.logger },
      { projectPath: project.path, path: wtPath, prior: task.priorAttempt, newBranch: branch },
    );
    if (kept !== null) return { ...kept, continued: true };
    await this.deps.git.createWorktree(project.path, {
      path: wtPath,
      branch,
      baseRef: head,
    });
    return { path: wtPath, branch, baseRef: head };
  }

  /**
   * The commit new work starts from. While a helper is at work in the integration folder, or left it
   * unexamined, that is the commit from before its turn: what it made may still be thrown away.
   */
  private async tipFor(run: TeamRun, integrationPath: string): Promise<string> {
    // Asked first: a turn that is thrown away in between is no longer noted, and its commit is gone.
    const beforeHelper = this.deps.persistence.getRun(run.id)?.unexaminedFrom;
    return (
      beforeHelper ?? (await this.deps.git.headCommit(integrationPath)) ?? run.baseRef ?? "HEAD"
    );
  }

  private worktreeUid(): string {
    return this.deps.persistence
      .idGenerator()
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8);
  }

  /** Whatever is in the folder without a commit is kept in a copy first. */
  removeWorktreeSafely(projectPath: string, worktreePath: string): Promise<void> {
    const deps = { ...this.deps, logger: this.logger };
    return removeTaskFolders(deps, this.deps.runId, projectPath, [worktreePath]);
  }

  cleanupTaskWorktrees(projectPath: string, threadIds: readonly string[]): Promise<void> {
    const deps = { ...this.deps, logger: this.logger };
    return cleanupThreadWorktrees(deps, this.deps.runId, projectPath, threadIds);
  }

  /** For a run that failed and may be resumed: folders with unsaved files stay as they are. */
  cleanupFailedRun(run: TeamRun, projectPath: string): Promise<void> {
    return cleanupAllRunWorktrees({
      store: this.deps.store,
      git: this.deps.git,
      persistence: this.deps.persistence,
      integration: this.deps.integration,
      run,
      projectPath,
      includeIntegration: true,
      unsaved: "keep",
      logger: this.logger,
    });
  }

  /** What a task's worker is told of the work that is already in `cwd`. */
  mergedWork(runId: string, task: TeamTask, cwd: string | null): Promise<MergedWork> {
    return mergedWorkFor(this.deps.git, this.deps.persistence.listTasks(runId), task, cwd);
  }

  escalateTask(runId: string, taskId: string, reason: string, code?: EscalationCode): void {
    this.deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      status: "escalated",
      escalation: reason,
      escalationCode: code,
    }));
  }

  /** Agent settings changed in the task's folder: no agent opens there again, on a retry neither. */
  refuseFolder(runId: string, task: TeamTask, reason: string): void {
    const { persistence } = this.deps;
    persistence.updateTask(runId, task.id, (current) => ({
      ...current,
      freshRetry: true,
      reviewPanel: undefined,
    }));
    persistence.postSystem(runId, `Task "${task.planned.id}": ${reason}`);
    this.escalateTask(runId, task.id, reason);
  }
}

export async function cleanupAllRunWorktrees(input: {
  store: Store;
  git: WorkspaceGit;
  persistence: Pick<TeamPersistence, "postSystem">;
  integration: TeamIntegration;
  run: TeamRun;
  projectPath: string;
  includeIntegration: boolean;
  /** What happens to a folder with files in no commit; a copy is the default. */
  unsaved?: "copy" | "keep";
  logger: Logger;
}): Promise<void> {
  const isIntegration = (path: string) => input.integration.isIntegrationFolder(input.run.id, path);
  const workerPaths = new Set<string>();
  for (const thread of input.store.listThreads({
    projectId: input.run.projectId,
    includeArchived: true,
  })) {
    if (thread.team?.runId !== input.run.id || thread.worktree === null) continue;
    if (isIntegration(thread.worktree.path)) continue;
    workerPaths.add(thread.worktree.path);
  }
  for (const task of input.store.listTeamTasks(input.run.id)) {
    const wt = task.pipeline?.worktreePath;
    if (wt == null || isIntegration(wt)) continue;
    workerPaths.add(wt);
  }
  await removeTaskFolders(input, input.run.id, input.projectPath, workerPaths, input.unsaved);
  await removeBaselineWorktrees(input);
  if (input.includeIntegration) {
    await input.integration.removeIntegrationWorktree(input.run, input.projectPath);
  }
}

/** A base check's folder outlives it when the server dies or something still holds the folder. */
async function removeBaselineWorktrees(input: {
  git: WorkspaceGit;
  integration: TeamIntegration;
  run: TeamRun;
  projectPath: string;
  logger: Logger;
}): Promise<void> {
  const runFolder = comparePathKey(dirname(input.integration.integrationPath(input.run.id)));
  try {
    const left = (await input.git.listWorktrees(input.projectPath)).filter(
      (worktree) =>
        comparePathKey(dirname(worktree.path)) === runFolder &&
        basename(worktree.path).startsWith(BASELINE_PREFIX),
    );
    await Promise.all(
      left.map((worktree) =>
        removeWorktreeSafely(input.git, input.projectPath, worktree.path, input.logger),
      ),
    );
  } catch (error) {
    input.logger.warn("could not look for base check folders", { runId: input.run.id, error });
  }
}

export async function commitIfDirty(
  git: WorkspaceGit,
  cwd: string,
  message: string,
): Promise<void> {
  try {
    await git.commitAll(cwd, message);
  } catch (error) {
    if (error instanceof ConflictError) return;
    throw error;
  }
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function comparePathKey(filePath: string): string {
  const normalized = resolve(filePath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
