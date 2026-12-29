import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  ConflictError,
  isReadOnlyTeamRole,
  NotFoundError,
  ProjectSchema,
  ThreadSchema,
  ValidationError,
  type RpcParams,
  type RpcResult,
  type Thread,
  type ThreadItem,
  type TurnInput,
} from "@chorus/core";

import type { AttachmentUsesPort } from "@/domain/attachments/attachmentUses.js";
import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store, StreamKey } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import { readThreadWindow } from "@/domain/streams/threadWindow.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { EarlyRest } from "./earlyRest.js";
import type { FolderRestores } from "./folderRestores.js";
import { ThreadGitActions } from "./threadGitActions.js";
import { ThreadLeftovers } from "./threadLeftovers.js";
import { ThreadLifecycleSweep } from "./threadLifecycleSweep.js";
import { requireAnswered, requireIdle } from "./idleGuard.js";
import { forkOf } from "./threadFork.js";
import type {
  ActiveThreadSession,
  CreateTeamThreadOptions,
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadSendOptions,
  ThreadServicePort,
} from "./threadPorts.js";
import {
  emitShellEvent,
  emitThreadEvent,
  emitThreadUpsert,
  recoverThreadsOnStartup,
} from "./threadRecovery.js";
import { ThreadSessionManager } from "./threadSessionManager.js";
import { ThreadWorkspace, worktreePathKey } from "./threadWorkspace.js";
import { revertWorkspace } from "./workspaceRevert.js";

export interface ThreadServiceDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  projects: ProjectServicePort;
  git: WorkspaceGit;
  worktreesDir: string;
  /** Whoever puts files back in a folder does it with this one, so that turns there wait. */
  restores: FolderRestores;
  /** Parent directory of every scratch thread directory, `<dataDir>/scratch`. */
  scratchDir: string;
  /** Called when a thread settles so its open terminals can be closed. */
  onThreadSettled?: (threadId: string) => void;
  /** Told which provider session each thread runs, so its usage can be marked "via Chorus". */
  providerSessions?: ProviderSessionLedgerPort;
  /** Deletes the uploads that only a deleted thread used. */
  attachments?: Pick<AttachmentUsesPort, "beforeDelete">;
  /** Whether the PC has too little free memory; omitted means sessions only rest when it is time. */
  isMemoryShort?: () => boolean;
  /** Sends whoever has a stream open what is there now, `unsavedNotice` included. */
  refreshStream?: (stream: StreamKey) => void;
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
  private readonly scratchDir: string;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly restores: FolderRestores;
  private readonly sessions: ThreadSessionManager;
  private readonly gitActions: ThreadGitActions;
  private readonly workspace: ThreadWorkspace;
  private readonly lifecycle: ThreadLifecycleSweep;
  private readonly earlyRest: EarlyRest;
  private readonly onThreadClosed?: (threadId: string) => void;
  private readonly leftovers: ThreadLeftovers;
  private readonly logger: Logger;

  constructor(deps: ThreadServiceDeps) {
    this.store = deps.store;
    this.unitOfWork = deps.unitOfWork;
    this.providers = deps.providers;
    this.projects = deps.projects;
    this.git = deps.git;
    this.worktreesDir = deps.worktreesDir;
    this.scratchDir = deps.scratchDir;
    this.onThreadClosed = deps.onThreadSettled;
    this.clock = deps.clock ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    const logger = deps.logger ?? getLogger("threads.service");
    this.logger = logger;
    this.leftovers = new ThreadLeftovers({ ...deps, logger });

    this.restores = deps.restores;
    this.sessions = new ThreadSessionManager({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      liveOutput: deps.liveOutput,
      providers: deps.providers,
      projects: deps.projects,
      git: deps.git,
      restores: this.restores,
      clock: this.clock,
      newId: this.newId,
      logger,
      refreshStream: deps.refreshStream ?? (() => undefined),
      ...(deps.providerSessions === undefined ? {} : { providerSessions: deps.providerSessions }),
    });
    this.gitActions = new ThreadGitActions({
      store: deps.store,
      projects: deps.projects,
      git: deps.git,
    });
    this.workspace = new ThreadWorkspace({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      git: deps.git,
      worktreesDir: deps.worktreesDir,
      work: this.sessions,
      closeSession: (threadId) => this.sessions.closeSession(threadId),
      ...(deps.onThreadSettled === undefined ? {} : { onThreadClosed: deps.onThreadSettled }),
      clock: this.clock,
      logger,
    });
    this.earlyRest = new EarlyRest({
      sessions: () => this.sessions.earlyRestFacts(),
      rest: (threadId) => this.sessions.restSession(threadId),
      nowMs: () => Date.parse(this.clock()),
      logger,
    });
    const { isMemoryShort = () => false } = deps;
    this.lifecycle = new ThreadLifecycleSweep({
      store: deps.store,
      unitOfWork: deps.unitOfWork,
      preferences: () => deps.projects.getPreferences(),
      isSessionBusy: (threadId) => this.sessions.isBusy(threadId),
      closeSession: (threadId) => this.sessions.closeSession(threadId),
      closePutAwaySessions: (nowMs) => this.sessions.closePutAwaySessions(nowMs),
      restIdleSessions: (nowMs, idleMs) => this.sessions.restIdleSessions(nowMs, idleMs),
      restForMemory: () => this.restQuietSessions(() => !isMemoryShort(), "free memory is low"),
      ...(deps.onThreadSettled === undefined ? {} : { onThreadSettled: deps.onThreadSettled }),
      clock: this.clock,
      logger,
    });
  }

  async create(params: RpcParams<"threads.create">, options?: ThreadSendOptions): Promise<Thread> {
    if (this.providers.getEntry(params.profileId) === null) {
      throw new NotFoundError("Provider profile", params.profileId);
    }

    const threadId = this.newId();
    const title = params.title ?? "";
    let worktree: Thread["worktree"] = null;
    let scratchDir: string | null = null;

    if (params.projectId === null) {
      if (params.worktree !== null) {
        throw new ValidationError(
          "Scratch threads cannot use a git worktree until promoted to a project",
        );
      }
      scratchDir = join(this.scratchDir, threadId);
      mkdirSync(scratchDir, { recursive: true });
    } else {
      const project = this.store.getProject(params.projectId);
      if (project === null) throw new NotFoundError("Project", params.projectId);

      if (params.worktree?.reuseFromThreadId !== undefined) {
        worktree = await this.workspace.reuse(project, params.worktree.reuseFromThreadId);
      } else if (params.worktree !== null) {
        worktree = await this.workspace.createForThread(project, {
          threadId,
          title,
          ...(params.worktree.branch === undefined ? {} : { branch: params.worktree.branch }),
        });
      }
    }

    const now = this.clock();
    const thread = ThreadSchema.parse({
      id: threadId,
      projectId: params.projectId,
      title,
      profileId: params.profileId,
      model: params.model,
      mode: params.mode,
      light: params.light,
      status: "idle",
      worktree,
      nativeSessionId: null,
      parent: null,
      team: null,
      archived: false,
      pinned: false,
      scratch: params.projectId === null,
      scratchDir,
      lifecycle: "active",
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
      await this.send(
        {
          threadId: thread.id,
          text: params.message.text,
          attachments: params.message.attachments,
          delivery: "queue",
        },
        options,
      );
      return this.store.getThread(thread.id) ?? thread;
    }

    return thread;
  }

  async send(
    params: RpcParams<"threads.send">,
    options?: ThreadSendOptions,
  ): Promise<RpcResult<"threads.send">> {
    const thread = this.requireThread(params.threadId);
    const { clientMessageId } = params;
    if (clientMessageId !== undefined) {
      const repeated = this.sessions.repeatOf(thread.id, clientMessageId);
      if (repeated !== null) return repeated;
    }
    if (thread.archived) {
      throw new ConflictError("Cannot send messages to an archived thread");
    }
    if (thread.projectId !== null && this.store.getProject(thread.projectId) === null) {
      throw new NotFoundError("Project", thread.projectId);
    }
    if (this.providers.getEntry(thread.profileId) === null) {
      throw new NotFoundError("Provider profile", thread.profileId);
    }

    // A message wakes a snoozed thread, or reopens a settled one, before the turn starts.
    this.wakeThread(thread.id);
    return this.sessions.send(
      this.store.getThread(thread.id) ?? thread,
      { text: params.text, attachments: params.attachments },
      params.delivery,
      { ...options, ...(clientMessageId === undefined ? {} : { clientMessageId }) },
    );
  }

  async interrupt(params: RpcParams<"threads.interrupt">): Promise<{ ok: true }> {
    this.requireThread(params.threadId);
    await this.sessions.interrupt(params.threadId, params.runId);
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
      requireIdle(existing, this.sessions, "changing its account");
    }

    const snooze = snoozePatch(patch);
    let settling = false;
    let archiving = false;

    const updated = this.unitOfWork.run((tx) => {
      const current = tx.getThread(params.threadId);
      if (current === null) throw new NotFoundError("Thread", params.threadId);
      settling = patch.lifecycle === "settled" && current.lifecycle !== "settled";
      archiving = !current.archived && patch.archived === true;
      if (settling || archiving) {
        requireAnswered(current.id, this.sessions, archiving ? "archiving" : "settling");
      }
      const next = ThreadSchema.parse({
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.profileId !== undefined ? { profileId: patch.profileId } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.lifecycle !== undefined ? { lifecycle: patch.lifecycle } : {}),
        ...(patch.autoSettle !== undefined ? { autoSettle: patch.autoSettle } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.linkedPr !== undefined ? { linkedPr: patch.linkedPr } : {}),
        ...(patch.light !== undefined ? { light: patch.light } : {}),
        ...(snooze === undefined ? {} : snooze),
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
    } else if (!settling) {
      await this.sessions.applyLiveSettings(updated.id, {
        ...(patch.model !== undefined ? { model: updated.model } : {}),
        ...(patch.mode !== undefined ? { mode: updated.mode } : {}),
      });
    }

    if (settling) {
      await this.closeIdleRuntime(updated.id);
    }

    if (archiving) {
      this.onThreadClosed?.(updated.id);
      if (!this.sessions.isBusy(updated.id) || this.sessions.waitsForOwnerOnly(updated.id)) {
        await this.sessions.closeSession(updated.id);
      }
    }

    return updated;
  }

  async delete(params: RpcParams<"threads.delete">): Promise<RpcResult<"threads.delete">> {
    const removeLeftovers = this.leftovers.beforeDelete(this.requireThread(params.threadId));
    this.onThreadClosed?.(params.threadId);
    await this.sessions.deleteThreadRuntime(params.threadId);

    this.unitOfWork.run((tx) => {
      if (tx.getThread(params.threadId) === null) return;
      tx.deleteThread(params.threadId);
      emitShellEvent(tx, { type: "thread.removed", threadId: params.threadId });
      emitThreadEvent(tx, params.threadId, { type: "thread.removed", threadId: params.threadId });
    });
    return { ok: true, ...(await removeLeftovers()) };
  }

  history(params: RpcParams<"threads.history">): RpcResult<"threads.history"> {
    this.requireThread(params.threadId);
    return readThreadWindow(this.store, params.threadId, {
      beforeOrdinal: params.beforeOrdinal,
      maxRuns: params.maxRuns,
    });
  }

  async fork(params: RpcParams<"threads.fork">): Promise<Thread> {
    const parent = this.requireThread(params.threadId);
    const id = this.newId();
    const scratchDir = parent.scratch ? join(this.scratchDir, id) : null;
    if (scratchDir !== null) mkdirSync(scratchDir, { recursive: true });
    const child = forkOf(this.store, parent, {
      id,
      title: params.title,
      scratchDir,
      now: this.clock(),
    });

    this.unitOfWork.run((tx) => {
      tx.putThread(child);
      emitThreadUpsert(tx, child);
    });

    if (!parent.scratch && parent.nativeSessionId !== null) {
      this.sessions.markPendingFork(child.id, parent.nativeSessionId);
    }

    return child;
  }

  async revert(params: RpcParams<"threads.revert">): Promise<{ ok: true }> {
    const thread = this.requireThread(params.threadId);
    await revertWorkspace(
      {
        store: this.store,
        unitOfWork: this.sessions.writesOf(thread.id),
        projects: this.projects,
        git: this.git,
        restores: this.restores,
        work: this.sessions,
        clock: this.clock,
        newId: this.newId,
      },
      thread,
      params.runId,
    );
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

  gitCommits(params: RpcParams<"git.commits">): Promise<RpcResult<"git.commits">> {
    return this.gitActions.gitCommits(params);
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

  gitListPullRequests(
    params: RpcParams<"git.listPullRequests">,
  ): Promise<RpcResult<"git.listPullRequests">> {
    return this.gitActions.gitListPullRequests(params);
  }

  gitGetPullRequest(
    params: RpcParams<"git.getPullRequest">,
  ): Promise<RpcResult<"git.getPullRequest">> {
    return this.gitActions.gitGetPullRequest(params);
  }

  gitCommentPullRequest(params: RpcParams<"git.commentPullRequest">): Promise<{ ok: true }> {
    return this.gitActions.gitCommentPullRequest(params);
  }

  gitMergePullRequest(params: RpcParams<"git.mergePullRequest">): Promise<{ ok: true }> {
    return this.gitActions.gitMergePullRequest(params);
  }

  /** Linking a pull request is an ordinary thread patch, so the shell stream stays in sync. */
  gitLinkPullRequest(params: RpcParams<"git.linkPullRequest">): Promise<Thread> {
    return this.update({ threadId: params.threadId, patch: { linkedPr: params.pullRequest } });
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
    if (thread.projectId !== null && this.store.getProject(thread.projectId) === null) {
      throw new NotFoundError("Project", thread.projectId);
    }
    if (this.providers.getEntry(thread.profileId) === null) {
      throw new NotFoundError("Provider profile", thread.profileId);
    }
    return this.sessions.runTeamTurn(thread, input, options);
  }

  steerTeamTurn(threadId: string, input: TurnInput): Promise<boolean> {
    return this.sessions.steerRunning(threadId, input);
  }

  closeThreadSession(threadId: string): Promise<void> {
    return this.sessions.closeSession(threadId);
  }

  /** Ends the sessions of chats that went with their project; the caller does not wait for it. */
  closeRemovedThreads(threadIds: readonly string[]): void {
    for (const threadId of threadIds) {
      this.sessions.deleteThreadRuntime(threadId).catch((error: unknown) => {
        this.logger.warn("could not end the session of a removed chat", { threadId, error });
      });
    }
  }

  restThreadSession(threadId: string): Promise<boolean> {
    return this.sessions.restSession(threadId, { endPrograms: true });
  }

  restQuietSessions(isEnough: () => boolean, reason: string): Promise<string[]> {
    return this.earlyRest.restUntil(isEnough, reason);
  }

  listActiveSessions(): ActiveThreadSession[] {
    return this.sessions.listActiveSessions().map((session) => {
      const thread = this.store.getThread(session.id);
      const title = thread?.title ?? "";
      return {
        id: session.id,
        label: title === "" ? session.id : title,
        profileId: session.profileId ?? thread?.profileId ?? "",
      };
    });
  }

  recoverOnStartup(): void {
    recoverThreadsOnStartup(this.store, this.unitOfWork, this.clock);
    this.leftovers.resume();
  }

  /** Saves what running turns have written so far, for a shutdown that may be cut short. */
  saveRunning(): void {
    this.sessions.saveRunning();
  }

  /** What the owner has to know about a thread that cannot be saved for now. */
  unsavedNotice(threadId: string): ThreadItem | null {
    return this.sessions.unsavedNotice(threadId);
  }

  shutdown(): Promise<void> {
    this.lifecycle.stopTimers();
    return this.sessions.shutdown();
  }

  private requireThread(threadId: string): Thread {
    const thread = this.store.getThread(threadId);
    if (thread === null) throw new NotFoundError("Thread", threadId);
    return thread;
  }

  /**
   * Turns a scratch thread into a project in place: the same thread keeps its id, runs, items and
   * requests, and its scratch directory becomes the project checkout.
   */
  async promoteScratch(
    params: RpcParams<"threads.promoteScratch">,
  ): Promise<RpcResult<"threads.promoteScratch">> {
    const thread = this.requireThread(params.threadId);
    if (thread.archived) {
      throw new ConflictError(
        "Restore an archived scratch thread before turning it into a project",
      );
    }
    const scratchDir = requireScratchDir(thread);
    requireIdle(thread, this.sessions, "turning this thread into a project");

    mkdirSync(scratchDir, { recursive: true });
    if (params.initGit !== false && !(await this.git.isRepository(scratchDir))) {
      await this.git.initRepository(scratchDir);
    }

    const now = this.clock();
    const name = params.name?.trim() || thread.title.trim() || `Scratch ${thread.id.slice(0, 8)}`;
    const defaultMode = this.projects.getPreferences().defaultMode;

    return this.unitOfWork.run((tx) => {
      const current = tx.getThread(thread.id);
      if (current === null) throw new NotFoundError("Thread", thread.id);
      if (current.archived) {
        throw new ConflictError(
          "Restore an archived scratch thread before turning it into a project",
        );
      }
      const projectPath = requireScratchDir(current);
      const canonical = worktreePathKey(projectPath);
      const duplicate = tx
        .listProjects()
        .find((existing) => worktreePathKey(existing.path) === canonical);
      if (duplicate !== undefined) {
        throw new ConflictError(`Project "${duplicate.name}" is already registered at that path`);
      }

      const project = ProjectSchema.parse({
        id: this.newId(),
        name,
        path: projectPath,
        checkCommand: null,
        defaultModel: null,
        defaultMode,
        createdAt: now,
        updatedAt: now,
      });
      const updated = ThreadSchema.parse({
        ...current,
        projectId: project.id,
        scratch: false,
        scratchDir: null,
        updatedAt: now,
      });

      tx.putProject(project);
      emitShellEvent(tx, { type: "project.upserted", project });
      tx.putThread(updated);
      emitThreadUpsert(tx, updated);
      return { project, thread: updated };
    });
  }

  /** Moves an idle thread into another project, refusing to throw away uncommitted work. */
  async move(params: RpcParams<"threads.move">): Promise<Thread> {
    return this.workspace.move(this.requireThread(params.threadId), params);
  }

  worktreeHealth(
    params: RpcParams<"threads.worktreeHealth">,
  ): Promise<RpcResult<"threads.worktreeHealth">> {
    return this.workspace.health(this.requireThread(params.threadId));
  }

  /** Recreates a missing worktree, or detaches the thread onto its project checkout. */
  async recoverWorktree(params: RpcParams<"threads.recoverWorktree">): Promise<Thread> {
    return this.workspace.recover(this.requireThread(params.threadId), params.strategy);
  }

  /** Stores a new sidebar order; `1` is the first thread of its section. */
  reorder(params: RpcParams<"threads.reorder">): { ok: true } {
    this.unitOfWork.run((tx) => {
      params.threadIds.forEach((threadId, index) => {
        const thread = tx.getThread(threadId);
        if (thread === null) return;
        const sortOrder = index + 1;
        if (thread.sortOrder === sortOrder) return;
        const reordered = ThreadSchema.parse({ ...thread, sortOrder });
        tx.putThread(reordered);
        emitShellEvent(tx, { type: "thread.upserted", thread: reordered });
      });
    });
    return { ok: true };
  }

  /** Wakes due snoozes and settles idle threads older than the configured number of days. */
  sweepLifecycle(): Promise<void> {
    return this.lifecycle.sweep();
  }

  startLifecycleTimers(intervalMs?: number): void {
    this.lifecycle.startTimers(intervalMs);
  }

  private wakeThread(threadId: string): void {
    this.lifecycle.wake(threadId);
  }

  private closeIdleRuntime(threadId: string): Promise<void> {
    return this.lifecycle.closeIdleRuntime(threadId);
  }
}

/** The scratch thread's directory, or a conflict when the thread is not a scratch thread. */
function requireScratchDir(thread: Thread): string {
  if (!thread.scratch || thread.scratchDir === null) {
    throw new ConflictError("Only a scratch thread can be turned into a project");
  }
  return thread.scratchDir;
}

/** Snooze bookkeeping for one update: settling or waking clears it, snoozing stores the wake time. */
function snoozePatch(
  patch: RpcParams<"threads.update">["patch"],
): { snoozedUntil: string | null } | undefined {
  if (patch.lifecycle === "settled" || patch.lifecycle === "active") {
    return { snoozedUntil: null };
  }
  if (patch.lifecycle === "snoozed") return { snoozedUntil: patch.snoozedUntil ?? null };
  if (patch.snoozedUntil !== undefined) return { snoozedUntil: patch.snoozedUntil };
  return undefined;
}
