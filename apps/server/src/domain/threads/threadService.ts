import { dirname, resolve } from "node:path";

import {
  ConflictError,
  isReadOnlyTeamRole,
  NotFoundError,
  ThreadSchema,
  type RpcParams,
  type RpcResult,
  type Thread,
  type TurnInput,
} from "@chorus/core";

import { branchNameFor } from "@/domain/git/branchNames.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { ThreadGitActions } from "./threadGitActions.js";
import type {
  CreateTeamThreadOptions,
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadServicePort,
} from "./threadPorts.js";
import {
  emitShellEvent,
  emitThreadEvent,
  emitThreadUpsert,
  isActiveThreadStatus,
  recoverThreadsOnStartup,
} from "./threadRecovery.js";
import { ThreadSessionManager } from "./threadSessionManager.js";

const CHECKPOINT_PREFIX = "refs/chorus/checkpoints/";

export interface ThreadServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  projects: ProjectServicePort;
  git: WorkspaceGit;
  worktreesDir: string;
  clock?: () => string;
  newId?: () => string;
  logger?: Logger;
}

/** Coordinates durable threads, provider sessions, turn queues, git actions, and startup recovery. */
export class ThreadService implements ThreadServicePort {
  private readonly store: Store;
  private readonly unitOfWork: UnitOfWork;
  private readonly providers: ProviderRegistryPort;
  private readonly projects: ProjectServicePort;
  private readonly git: WorkspaceGit;
  private readonly worktreesDir: string;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly sessions: ThreadSessionManager;
  private readonly gitActions: ThreadGitActions;

  constructor(deps: ThreadServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.providers = deps.providers;
    this.projects = deps.projects;
    this.git = deps.git;
    this.worktreesDir = deps.worktreesDir;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    const logger = deps.logger ?? getLogger("threads.service");

    this.sessions = new ThreadSessionManager({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      liveOutput: deps.liveOutput,
      providers: deps.providers,
      projects: deps.projects,
      git: deps.git,
      clock: this.clock,
      newId: this.newId,
      logger,
    });
    this.gitActions = new ThreadGitActions({
      store: deps.store,
      projects: deps.projects,
      git: deps.git,
    });
  }

  async create(params: RpcParams<"threads.create">): Promise<Thread> {
    const project = this.store.getProject(params.projectId);
    if (project === null) throw new NotFoundError("Project", params.projectId);
    if (this.providers.getEntry(params.profileId) === null) {
      throw new NotFoundError("Provider profile", params.profileId);
    }

    const threadId = this.newId();
    const title = params.title ?? "";
    let worktree: Thread["worktree"] = null;

    if (params.worktree?.reuseFromThreadId !== undefined) {
      worktree = await this.reuseWorktree(project, params.worktree.reuseFromThreadId);
    } else if (params.worktree !== null) {
      if (!(await this.git.isRepository(project.path))) {
        throw new ConflictError(
          "Cannot create a worktree for a project that is not a git repository",
        );
      }
      const baseRef = await this.git.headCommit(project.path);
      if (baseRef === null) {
        throw new ConflictError("Cannot create a worktree in a repository with no commits");
      }
      const customBranch = params.worktree.branch?.trim() ?? "";
      const branch =
        customBranch !== "" ? customBranch : branchNameFor("thread", title || "thread", threadId);
      const path = joinChildPath(this.worktreesDir, threadId);
      await this.git.createWorktree(project.path, { path, branch, baseRef });
      worktree = { path, branch, baseRef };
    }

    const now = this.clock();
    const thread = ThreadSchema.parse({
      id: threadId,
      projectId: params.projectId,
      title,
      profileId: params.profileId,
      model: params.model,
      mode: params.mode,
      status: "idle",
      worktree,
      nativeSessionId: null,
      parent: null,
      team: null,
      archived: false,
      pinned: false,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: now,
      updatedAt: now,
    });

    this.unitOfWork.run((tx) => {
      tx.putThread(thread);
      emitThreadUpsert(tx, thread);
    });

    if (params.message !== undefined) {
      await this.send({
        threadId: thread.id,
        text: params.message.text,
        attachments: params.message.attachments,
        delivery: "queue",
      });
      return this.store.getThread(thread.id) ?? thread;
    }

    return thread;
  }

  async send(params: RpcParams<"threads.send">): Promise<RpcResult<"threads.send">> {
    const thread = this.requireThread(params.threadId);
    if (thread.archived) {
      throw new ConflictError("Cannot send messages to an archived thread");
    }
    if (this.store.getProject(thread.projectId) === null) {
      throw new NotFoundError("Project", thread.projectId);
    }
    if (this.providers.getEntry(thread.profileId) === null) {
      throw new NotFoundError("Provider profile", thread.profileId);
    }

    return this.sessions.send(
      thread,
      { text: params.text, attachments: params.attachments },
      params.delivery,
    );
  }

  async interrupt(params: RpcParams<"threads.interrupt">): Promise<{ ok: true }> {
    this.requireThread(params.threadId);
    await this.sessions.interrupt(params.threadId);
    return { ok: true };
  }

  async respond(params: RpcParams<"threads.respond">): Promise<{ ok: true }> {
    this.requireThread(params.threadId);
    await this.sessions.respond(params.threadId, params.requestId, params.decision);
    return { ok: true };
  }

  async update(params: RpcParams<"threads.update">): Promise<Thread> {
    const existing = this.requireThread(params.threadId);
    const { patch } = params;
    const nextProfileId = patch.profileId;
    const profileChanged = nextProfileId !== undefined && nextProfileId !== existing.profileId;
    if (
      isReadOnlyTeamRole(existing.team?.role) &&
      (profileChanged ||
        patch.model !== undefined ||
        (patch.mode !== undefined && patch.mode !== "plan"))
    ) {
      throw new ConflictError("Reviewers and judges keep their assigned model and Plan mode");
    }

    if (profileChanged) {
      if (this.providers.getEntry(nextProfileId) === null) {
        throw new NotFoundError("Provider profile", nextProfileId);
      }
      if (isActiveThreadStatus(existing.status) || this.sessions.isBusy(existing.id)) {
        throw new ConflictError("Cannot switch provider profile while a turn is active");
      }
    }

    const updated = this.unitOfWork.run((tx) => {
      const current = tx.getThread(params.threadId);
      if (current === null) throw new NotFoundError("Thread", params.threadId);
      const next = ThreadSchema.parse({
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.profileId !== undefined ? { profileId: patch.profileId } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(profileChanged ? { nativeSessionId: null } : {}),
        updatedAt: this.clock(),
      });

      tx.putThread(next);
      emitThreadEvent(tx, next.id, { type: "thread.upserted", thread: next });

      if (!current.archived && next.archived) {
        emitShellEvent(tx, { type: "thread.removed", threadId: next.id });
      } else if (!next.archived) {
        emitShellEvent(tx, { type: "thread.upserted", thread: next });
      }
      return next;
    });

    if (profileChanged) {
      this.sessions.markPendingFork(updated.id, null);
      await this.sessions.closeSession(updated.id);
    } else {
      await this.sessions.applyLiveSettings(updated.id, {
        ...(patch.model !== undefined ? { model: updated.model } : {}),
        ...(patch.mode !== undefined ? { mode: updated.mode } : {}),
      });
    }

    if (!existing.archived && updated.archived && !this.sessions.isBusy(updated.id)) {
      await this.sessions.closeSession(updated.id);
    }

    return updated;
  }

  async delete(params: RpcParams<"threads.delete">): Promise<{ ok: true }> {
    this.requireThread(params.threadId);
    await this.sessions.deleteThreadRuntime(params.threadId);

    this.unitOfWork.run((tx) => {
      if (tx.getThread(params.threadId) === null) return;
      tx.deleteThread(params.threadId);
      emitShellEvent(tx, { type: "thread.removed", threadId: params.threadId });
      emitThreadEvent(tx, params.threadId, { type: "thread.removed", threadId: params.threadId });
    });
    return { ok: true };
  }

  history(params: RpcParams<"threads.history">): RpcResult<"threads.history"> {
    this.requireThread(params.threadId);
    const newestFirst = this.store.listRuns(params.threadId, {
      beforeOrdinal: params.beforeOrdinal,
      limit: params.maxRuns + 1,
    });
    const hasOlder = newestFirst.length > params.maxRuns;
    const runs = newestFirst.slice(0, params.maxRuns).reverse();
    const runIds = runs.map((run) => run.id);
    const items = this.store.listItems(runIds);
    const requests =
      runIds.length === 0 ? [] : this.store.listRequests(params.threadId, { runIds });
    return { runs, items, requests, hasOlder };
  }

  async fork(params: RpcParams<"threads.fork">): Promise<Thread> {
    const parent = this.requireThread(params.threadId);
    const now = this.clock();
    const title = params.title ?? (parent.title === "" ? "Fork" : `${parent.title} (fork)`);
    const child = ThreadSchema.parse({
      id: this.newId(),
      projectId: parent.projectId,
      title,
      profileId: parent.profileId,
      model: parent.model,
      mode: parent.mode,
      status: "idle",
      worktree: parent.worktree === null ? null : { ...parent.worktree },
      nativeSessionId: null,
      parent: { threadId: parent.id, kind: "fork" },
      team: null,
      archived: false,
      pinned: false,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: now,
      updatedAt: now,
    });

    this.unitOfWork.run((tx) => {
      tx.putThread(child);
      emitThreadUpsert(tx, child);
    });

    if (parent.nativeSessionId !== null) {
      this.sessions.markPendingFork(child.id, parent.nativeSessionId);
    }

    return child;
  }

  async revert(params: RpcParams<"threads.revert">): Promise<{ ok: true }> {
    const thread = this.requireThread(params.threadId);
    if (isActiveThreadStatus(thread.status) || this.sessions.isBusy(thread.id)) {
      throw new ConflictError("Cannot revert workspace while the thread is active");
    }

    const run = this.store.getRun(params.runId);
    if (run === null || run.threadId !== thread.id) {
      throw new NotFoundError("Run", params.runId);
    }
    if (run.checkpointRef === null) {
      throw new ConflictError(`Run "${params.runId}" has no git checkpoint to revert to`);
    }

    const cwd = this.projects.resolveCwd(thread.projectId, thread.id);
    const refName = run.checkpointRef.startsWith(CHECKPOINT_PREFIX)
      ? run.checkpointRef.slice(CHECKPOINT_PREFIX.length)
      : run.checkpointRef;
    await this.git.restoreCheckpoint(cwd, refName);
    return { ok: true };
  }

  listArchived(params: RpcParams<"threads.listArchived">): Thread[] {
    return this.store
      .listThreads({
        ...(params.projectId === undefined ? {} : { projectId: params.projectId }),
        includeArchived: true,
        archivedOnly: true,
      })
      .filter((thread) => thread.archived);
  }

  gitStatus(params: RpcParams<"git.status">): Promise<RpcResult<"git.status">> {
    return this.gitActions.gitStatus(params);
  }

  gitDiff(params: RpcParams<"git.diff">): Promise<RpcResult<"git.diff">> {
    return this.gitActions.gitDiff(params);
  }

  gitCommit(params: RpcParams<"git.commit">): Promise<RpcResult<"git.commit">> {
    return this.gitActions.gitCommit(params);
  }

  gitPush(params: RpcParams<"git.push">): Promise<{ ok: true }> {
    return this.gitActions.gitPush(params);
  }

  gitOpenPullRequest(
    params: RpcParams<"git.openPullRequest">,
  ): Promise<RpcResult<"git.openPullRequest">> {
    return this.gitActions.gitOpenPullRequest(params);
  }

  gitBranches(params: RpcParams<"git.branches">): Promise<RpcResult<"git.branches">> {
    return this.gitActions.gitBranches(params);
  }

  createTeamThread(options: CreateTeamThreadOptions): Thread {
    if (this.store.getProject(options.projectId) === null) {
      throw new NotFoundError("Project", options.projectId);
    }
    const provider = this.providers.getEntry(options.profileId);
    if (provider === null) {
      throw new NotFoundError("Provider profile", options.profileId);
    }
    if (
      isReadOnlyTeamRole(options.team.role) &&
      (options.mode !== "plan" || !provider.capabilities.permissionModes.includes("plan"))
    ) {
      throw new ConflictError("Reviewers and judges require a provider with read-only Plan mode");
    }

    const now = this.clock();
    const thread = ThreadSchema.parse({
      id: this.newId(),
      projectId: options.projectId,
      title: options.title,
      profileId: options.profileId,
      model: options.model,
      mode: options.mode,
      status: "idle",
      worktree: options.worktree,
      nativeSessionId: null,
      parent:
        options.parentThreadId !== undefined && options.parentThreadId !== null
          ? { threadId: options.parentThreadId, kind: "team" }
          : null,
      team: options.team,
      archived: false,
      pinned: false,
      queuedCount: 0,
      tokens: null,
      lastError: null,
      lastRunId: null,
      createdAt: now,
      updatedAt: now,
    });

    this.unitOfWork.run((tx) => {
      tx.putThread(thread);
      emitThreadUpsert(tx, thread);
    });
    return thread;
  }

  runTeamTurn(
    threadId: string,
    input: TurnInput,
    options?: TeamTurnOptions,
  ): Promise<TeamTurnOutcome> {
    const thread = this.requireThread(threadId);
    if (thread.archived) {
      throw new ConflictError("Cannot run a turn on an archived thread");
    }
    if (this.store.getProject(thread.projectId) === null) {
      throw new NotFoundError("Project", thread.projectId);
    }
    if (this.providers.getEntry(thread.profileId) === null) {
      throw new NotFoundError("Provider profile", thread.profileId);
    }
    return this.sessions.runTeamTurn(thread, input, options);
  }

  closeThreadSession(threadId: string): Promise<void> {
    return this.sessions.closeSession(threadId);
  }

  recoverOnStartup(): void {
    recoverThreadsOnStartup(this.store, this.unitOfWork, this.clock);
  }

  shutdown(): Promise<void> {
    return this.sessions.shutdown();
  }

  private requireThread(threadId: string): Thread {
    const thread = this.store.getThread(threadId);
    if (thread === null) throw new NotFoundError("Thread", threadId);
    return thread;
  }

  private async reuseWorktree(
    project: { id: string; path: string },
    sourceId: string,
  ): Promise<NonNullable<Thread["worktree"]>> {
    const source = this.requireThread(sourceId);
    const worktree = source.worktree;
    if (
      source.projectId !== project.id ||
      source.team !== null ||
      worktree === null ||
      worktreePathKey(dirname(worktree.path)) !== worktreePathKey(this.worktreesDir)
    ) {
      throw new ConflictError("Choose a standalone worktree in this project");
    }
    if (!(await this.git.isRepository(worktree.path))) {
      throw new ConflictError("The existing worktree is missing. Choose a new worktree instead.");
    }
    const expected = worktreePathKey(worktree.path);
    const registered = (await this.git.listWorktrees(project.path)).find(
      ({ path }) => worktreePathKey(path) === expected,
    );
    if (registered?.branch == null) {
      throw new ConflictError(
        "The workspace needs a checked-out worktree branch before it can be reused",
      );
    }
    return { ...worktree, branch: registered.branch };
  }
}

function worktreePathKey(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function joinChildPath(dir: string, child: string): string {
  const separator = dir.includes("\\") ? "\\" : "/";
  const trimmed = dir.replace(/[\\/]+$/, "");
  return `${trimmed}${separator}${child}`;
}
