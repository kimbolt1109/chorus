import { join } from "node:path";

import {
  ConflictError,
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
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

import type { TeamBridge } from "./teamBridge.js";
import type { TeamIntegration } from "./teamIntegration.js";
import type { ActiveRoleCounts, TeamPersistence } from "./teamPersistence.js";

export interface TeamSessionPoolDeps {
  store: Store;
  persistence: TeamPersistence;
  threads: ThreadServicePort;
  git: WorkspaceGit;
  bridge: TeamBridge;
  integration: TeamIntegration;
  worktreesDir: string;
  bridgeBaseUrl: () => string | null;
}

/**
 * Shared live execution state for one TeamRunDriver: active session counts per role/profile,
 * per-thread MCP tokens, tracked background promises, and worker worktree helpers.
 */
export class TeamSessionPool {
  readonly active: ActiveRoleCounts = { workers: {}, reviewers: {}, judges: {}, merging: false };
  private readonly threadTokens = new Map<string, string>();
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly deps: TeamSessionPoolDeps) {}

  activeSessionsByProfile(): Record<string, number> {
    const total: Record<string, number> = {};
    for (const bucket of [this.active.workers, this.active.reviewers, this.active.judges]) {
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
    };
  }

  increment(role: "workers" | "reviewers" | "judges", profileId: string): void {
    this.active[role][profileId] = (this.active[role][profileId] ?? 0) + 1;
  }

  decrement(role: "workers" | "reviewers" | "judges", profileId: string): void {
    const next = (this.active[role][profileId] ?? 0) - 1;
    if (next <= 0) delete this.active[role][profileId];
    else this.active[role][profileId] = next;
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
  ): Promise<{ path: string; branch: string; baseRef: string }> {
    const integrationPath = await this.deps.integration.ensureIntegrationWorktree(
      run,
      project.path,
    );
    const integrationRef = run.integrationBranch ?? run.baseRef ?? "HEAD";
    const head = (await this.deps.git.headCommit(integrationPath)) ?? run.baseRef ?? "HEAD";
    const uid = this.deps.persistence
      .idGenerator()
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8);
    const branch = branchNameFor("task", `${task.planned.id}${branchTag}`, uid);
    const wtPath = join(
      this.deps.worktreesDir,
      `team-${run.id}`,
      `${task.planned.id}-${dirSuffix}-${uid}`,
    );
    await this.deps.git.createWorktree(project.path, {
      path: wtPath,
      branch,
      baseRef: integrationRef,
    });
    return { path: wtPath, branch, baseRef: head };
  }

  dependencySummaries(
    runId: string,
    dependsOn: readonly string[],
  ): Array<{ id: string; title: string; summary: string }> {
    if (dependsOn.length === 0) return [];
    const byId = new Map(this.deps.persistence.listTasks(runId).map((t) => [t.planned.id, t]));
    return dependsOn.flatMap((id) => {
      const dep = byId.get(id);
      return dep === undefined
        ? []
        : [
            {
              id: dep.planned.id,
              title: dep.planned.title,
              summary: dep.result?.summary ?? `(${dep.status})`,
            },
          ];
    });
  }

  escalateTask(runId: string, taskId: string, reason: string): void {
    this.deps.persistence.updateTask(runId, taskId, (current) => ({
      ...current,
      status: "escalated",
      escalation: reason,
    }));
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
