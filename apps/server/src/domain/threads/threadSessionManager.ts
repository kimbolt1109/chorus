import {
  ConflictError,
  isReadOnlyTeamRole,
  NotFoundError,
  type RequestDecision,
  type RequestState,
  type Run,
  type Thread,
  type ThreadItem,
  type TurnInput,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store, StreamKey } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { itemStreams, type LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { StoreWrites, UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import { runGuarded } from "@/lib/guarded.js";
import type { Logger } from "@/lib/logger.js";

import type { EarlyRestFacts } from "./earlyRest.js";
import type { FolderRestores } from "./folderRestores.js";
import type { AgentsAtWork } from "./idleGuard.js";
import { canRest, isIdleSessionDue, type SessionRestFacts } from "./idleSession.js";
import { LateWrites } from "./lateWrites.js";
import { ParagraphBuffer } from "./paragraphBuffer.js";
import { isStandingGrant } from "./restrictedTurn.js";
import {
  putBackRefused,
  tell,
  type RefusedSetting,
  type SessionSettings,
} from "./sessionSettings.js";
import { unstoppedTurnNotice } from "./sessionNotices.js";
import type {
  MessageOrigin,
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadSendOptions,
} from "./threadPorts.js";
import { isPutAway } from "./threadLifecycle.js";
import { ThreadQueueStore } from "./threadQueueStore.js";
import { classifyRuntimeFailure, emitThreadEvent, threadStreamKey } from "./threadRecovery.js";
import { ThreadSessionRunner, type PendingRun, type ThreadRuntime } from "./threadSessionRunner.js";
import { createActiveTurn, persistFlushedItem } from "./threadTurnEvents.js";
import { agentsAtWork, WAKE_GRACE_MS, worksUnattended } from "./unattendedTurns.js";
import { userMessage } from "./userMessages.js";

export type DeliveryMode = "queue" | "steer" | "interrupt";

export interface ThreadSessionManagerDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  projects: ProjectServicePort;
  git: WorkspaceGit;
  restores: FolderRestores;
  clock: () => string;
  newId: () => string;
  logger: Logger;
  providerSessions?: ProviderSessionLedgerPort;
  /** Sends whoever has a stream open what is there now, `unsavedNotice` included. */
  refreshStream: (stream: StreamKey) => void;
}

/** Coordinates per-thread run queues, steering, interrupts, approvals, and live session lifecycle. */
export class ThreadSessionManager {
  private readonly store: Store;
  private readonly liveOutput: LiveOutputHub;
  private readonly projects: ProjectServicePort;
  private readonly clock: () => string;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly lateWrites: LateWrites;
  private readonly queueStore: ThreadQueueStore;
  private readonly runner: ThreadSessionRunner;

  private readonly runtimes = new Map<string, ThreadRuntime>();
  /** Messages on their way into a turn, by thread and the id their client gave them. */
  private readonly sending = new Map<string, Promise<{ runId: string }>>();
  private shuttingDown = false;
  private shutdownTask: Promise<void> | null = null;

  constructor(deps: ThreadSessionManagerDeps) {
    this.store = deps.store;
    this.liveOutput = deps.liveOutput;
    this.projects = deps.projects;
    this.clock = deps.clock;
    this.newId = deps.newId;
    this.logger = deps.logger;
    this.lateWrites = new LateWrites({
      unitOfWork: deps.unitOfWork,
      logger: deps.logger,
      currentRunId: (threadId) =>
        deps.store.getThread(threadId)?.lastRunId ??
        deps.store.listRuns(threadId, { limit: 1 })[0]?.id ??
        null,
      refresh: (threadId) => deps.refreshStream(threadStreamKey(threadId)),
    });
    this.queueStore = new ThreadQueueStore(deps.store, deps.unitOfWork, deps.clock, deps.newId);
    this.runner = new ThreadSessionRunner({
      store: deps.store,
      lateWrites: this.lateWrites,
      liveOutput: deps.liveOutput,
      providers: deps.providers,
      projects: deps.projects,
      git: deps.git,
      restores: deps.restores,
      queueStore: this.queueStore,
      clock: deps.clock,
      newId: deps.newId,
      logger: deps.logger,
      isShuttingDown: () => this.shuttingDown,
      saveShown: ({ id, threadId }) => this.runtimes.get(threadId)?.paragraphBuffer.saveShown(id),
      onTurnSettled: (runtime) => this.drainQueue(runtime),
      ...(deps.providerSessions === undefined ? {} : { providerSessions: deps.providerSessions }),
    });
  }

  /** What became of a message with this id that came before, or null when none did. */
  repeatOf(threadId: string, clientMessageId: string): Promise<{ runId: string }> | null {
    const onItsWay = this.sending.get(messageKey(threadId, clientMessageId));
    if (onItsWay !== undefined) return onItsWay;
    const runId = this.store.findRunOfMessage(threadId, clientMessageId);
    return runId === null ? null : Promise.resolve({ runId });
  }

  send(
    thread: Thread,
    input: TurnInput,
    delivery: DeliveryMode,
    options?: ThreadSendOptions & MessageOrigin,
  ): Promise<{ runId: string }> {
    const sent = this.take(thread, input, delivery, options);
    if (options?.clientMessageId === undefined) return sent;
    const key = messageKey(thread.id, options.clientMessageId);
    this.sending.set(key, sent);
    const forget = (): void => void this.sending.delete(key);
    sent.then(forget, forget);
    return sent;
  }

  private async take(
    thread: Thread,
    input: TurnInput,
    delivery: DeliveryMode,
    options?: ThreadSendOptions & MessageOrigin,
  ): Promise<{ runId: string }> {
    if (this.shuttingDown) throw new ConflictError("Server is shutting down");
    const runtime = this.getOrCreateRuntime(thread.id);

    if (
      delivery === "steer" &&
      options?.freshSession !== true &&
      // Words that have to be checked as their turn starts cannot join one already running.
      options?.withoutWriteAccess !== true
    ) {
      const runId = await this.steerInto(runtime, thread.id, input, options);
      if (runId !== null) return { runId };
    }

    const run = this.enqueue(runtime, thread, input, options);
    const pending: PendingRun = {
      runId: run.id,
      input,
      ...(options?.freshSession === true ? { freshSession: true } : {}),
      ...(options?.withoutWriteAccess === true ? { withoutWriteAccess: true } : {}),
    };
    if (delivery === "interrupt") runtime.queue.unshift(pending);
    else runtime.queue.push(pending);

    if (!isRunning(runtime)) {
      this.drainQueue(runtime);
    } else if (delivery === "interrupt") {
      await this.stopFor(runtime, run.id);
    }
    return { runId: run.id };
  }

  /** Stops the turn at work for a message that is queued behind it, and so is taken in any case. */
  private async stopFor(runtime: ThreadRuntime, messageRunId: string): Promise<void> {
    const { threadId } = runtime;
    const runId = (runtime.active ?? runtime.background)?.runId;
    try {
      await this.runner.interruptActive(runtime);
    } catch (error) {
      this.logger.warn("a turn could not be stopped for a message", { threadId, runId, error });
      if (runId === undefined) return;
      const why = error instanceof Error ? error.message : String(error);
      const notice = unstoppedTurnNotice(messageRunId, why);
      persistFlushedItem(this.lateWrites.of(threadId), threadId, runId, notice);
    }
  }

  /** Stores a message as the thread's newest run. Throws, with nothing queued, when it cannot. */
  private enqueue(
    runtime: ThreadRuntime,
    thread: Thread,
    input: TurnInput,
    from?: MessageOrigin,
  ): Run {
    this.lateWrites.catchUp(thread.id);
    return this.queueStore.enqueueRun(thread, input, runtime.queue.length + 1, from);
  }

  /** Adds `input` to the turn a thread is running, if it has one that can take it; starts none. */
  async steerRunning(threadId: string, input: TurnInput): Promise<boolean> {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined || this.shuttingDown) return false;
    return (await this.steerInto(runtime, threadId, input)) !== null;
  }

  /** The run that took `input` in, or null when none could. */
  private async steerInto(
    runtime: ThreadRuntime,
    threadId: string,
    input: TurnInput,
    from?: MessageOrigin,
  ): Promise<string | null> {
    const { active, session } = runtime;
    if (active === null || !active.started || active.settled) return null;
    if (session === null || !session.capabilities.supportsSteer) return null;
    try {
      await session.steer(input);
    } catch (error) {
      if (error instanceof ConflictError) return null;
      throw error;
    }
    // What the agent said until now goes first, so that the message lands at its place.
    runtime.paragraphBuffer.flushAll();
    const message = userMessage(this.newId(), input, from);
    persistFlushedItem(this.lateWrites.of(threadId), threadId, active.runId, message);
    return active.runId;
  }

  runTeamTurn(
    thread: Thread,
    input: TurnInput,
    options?: TeamTurnOptions,
  ): Promise<TeamTurnOutcome> {
    if (this.shuttingDown) throw new ConflictError("Server is shutting down");
    if (options?.signal?.aborted === true) {
      const run = this.queueStore.createInterruptedRun(thread, input);
      return Promise.resolve(interruptedOutcome(run.id));
    }

    const runtime = this.getOrCreateRuntime(thread.id);
    return new Promise<TeamTurnOutcome>((resolve) => {
      const pending: PendingRun = {
        runId: this.enqueue(runtime, thread, input).id,
        input,
        ...(options === undefined ? {} : { teamOptions: options }),
        resolveTeam: resolve,
      };
      runtime.queue.push(pending);

      if (options?.signal !== undefined) {
        const signal = options.signal;
        const onQueueAbort = (): void => {
          const index = runtime.queue.indexOf(pending);
          if (index === -1) return;
          runtime.queue.splice(index, 1);
          this.cancelPendingRuns(runtime, [pending]);
        };
        signal.addEventListener("abort", onQueueAbort, { once: true });
        pending.cleanupQueueAbort = () => signal.removeEventListener("abort", onQueueAbort);
      }

      if (runtime.active === null) this.drainQueue(runtime);
    });
  }

  /**
   * Stops the turn that runs and drops what is queued. With no turn running it ends the work that
   * goes on in the background, unless the caller meant a run: that one has ended by itself.
   */
  async interrupt(threadId: string, runId?: string): Promise<void> {
    const runtime = this.runtimes.get(threadId);
    const cancelOrphans = (): void => {
      this.lateWrites.make(threadId, () => this.queueStore.cancelOrphanedQueuedRuns(threadId));
    };
    if (runtime === undefined) {
      cancelOrphans();
      return;
    }

    const cancelled = runtime.queue.splice(0);
    if (cancelled.length > 0) {
      this.cancelPendingRuns(runtime, cancelled);
    }

    if (isRunning(runtime) || (runId === undefined && worksUnattended(runtime))) {
      await this.runner.interruptActive(runtime);
      return;
    }

    if (cancelled.length === 0) cancelOrphans();
  }

  async respond(threadId: string, requestId: string, decision: RequestDecision): Promise<void> {
    const existing = this.store.getRequest(threadId, requestId);
    if (existing === null) throw new NotFoundError("Request", requestId);
    if (existing.status !== "open") {
      throw new ConflictError(`Request "${requestId}" is already ${existing.status}`);
    }
    if (
      existing.request.kind === "approval" &&
      isReadOnlyTeamRole(this.store.getThread(threadId)?.team?.role) &&
      decision.type !== "decline"
    ) {
      const chosen =
        decision.type === "option"
          ? existing.request.options.find(({ id }) => id === decision.optionId)
          : undefined;
      if (chosen?.kind !== "reject_once" && chosen?.kind !== "reject_always") {
        throw new ConflictError("Reviewers and judges cannot accept tool approvals in Plan mode");
      }
    }

    const runtime = this.runtimes.get(threadId);
    if (runtime?.session === null || runtime?.session === undefined) {
      throw new ConflictError(`Thread "${threadId}" has no live session to answer this request`);
    }

    const { session } = runtime;
    await session.respond(requestId, decision);
    if (isStandingGrant({ ...existing, decision }) && runtime.session === session) {
      runtime.hasStandingApproval = true;
    }

    const now = this.clock();
    this.lateWrites.of(threadId).run((tx) => {
      const current = tx.getRequest(threadId, requestId);
      if (current === null) return;
      const updated: RequestState = {
        ...current,
        status: "answered",
        decision,
        resolvedAt: current.resolvedAt ?? now,
      };
      tx.putRequest(updated);
      emitThreadEvent(tx, threadId, { type: "request.upserted", request: updated });
    });
  }

  /**
   * Tells a live session its thread's new model or mode. Throws, with the thread back at what the
   * session runs, when the CLI refuses it.
   */
  async applyLiveSettings(threadId: string, patch: Partial<SessionSettings>): Promise<void> {
    const runtime = this.runtimes.get(threadId);
    const session = runtime?.session ?? null;
    const runs = runtime?.sessionSettings ?? null;
    if (runtime === undefined || session === null || runs === null) return;
    const { supportsModelSwitch, supportsModeSwitch } = session.capabilities;
    const changes: Array<Partial<SessionSettings>> = [];
    if (patch.model !== undefined && supportsModelSwitch) changes.push({ model: patch.model });
    if (patch.mode !== undefined && supportsModeSwitch) changes.push({ mode: patch.mode });
    for (const change of changes) {
      // An answer given during a turn can be a promise for later, so the next turn asks again.
      const isFinal = !isRunning(runtime);
      let refused: RefusedSetting | null;
      try {
        refused = await tell(session, change);
      } catch (error) {
        // Claude refuses a live switch to full access; the next message opens a session that has it.
        if (change.mode === "full" && error instanceof ConflictError) continue;
        throw error;
      }
      if (refused !== null) {
        const unitOfWork = this.lateWrites.of(threadId);
        putBackRefused({ unitOfWork, clock: this.clock }, threadId, refused, runs);
        throw refused.error;
      }
      if (isFinal && !isRunning(runtime)) Object.assign(runs, change);
    }
  }

  markPendingFork(threadId: string, parentNativeSessionId: string | null): void {
    this.getOrCreateRuntime(threadId).pendingForkNativeSessionId = parentNativeSessionId;
  }

  /** A turn runs or waits, or agents of the last one go on. A command in the background is not work. */
  isBusy(threadId: string): boolean {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined) return false;
    return hasTurn(runtime) || runtime.backgroundAgents > 0;
  }

  /** A turn runs or waits, and something in it goes on only when the owner answers. */
  turnWaitsForOwner(threadId: string): boolean {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined || !hasTurn(runtime)) return false;
    return this.store.listRequests(threadId, { status: "open" }).length > 0;
  }

  /** No turn runs or waits, and an agent of the last one goes on only when the owner answers it. */
  waitsForOwnerOnly(threadId: string): boolean {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined || hasTurn(runtime)) return false;
    return this.store.listRequests(threadId, { status: "open" }).length > 0;
  }

  chatsAtWork(): string[] {
    return [...this.runtimes.keys()].filter((threadId) => this.isBusy(threadId));
  }

  /** None while a turn runs or waits, since that is what has to end first. */
  agentsAtWork(threadId: string): AgentsAtWork {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined || hasTurn(runtime)) return { count: 0, tasks: [] };
    return agentsAtWork(runtime, this.store);
  }

  /** Threads holding a live provider session, so the Maintenance panel can list and stop them. */
  listActiveSessions(): Array<{ id: string; profileId: string | null }> {
    const sessions: Array<{ id: string; profileId: string | null }> = [];
    for (const runtime of this.runtimes.values()) {
      if (runtime.deleted || runtime.session === null) continue;
      sessions.push({ id: runtime.threadId, profileId: runtime.sessionProfileId });
    }
    return sessions.sort((left, right) => left.id.localeCompare(right.id));
  }

  async closeSession(threadId: string): Promise<void> {
    const runtime = this.runtimes.get(threadId);
    if (runtime !== undefined) await this.runner.closeSession(runtime);
  }

  /**
   * Puts a thread's session to rest when it safely can: the process closes and the next message
   * resumes it. Says whether it did. Programs left running keep it open, unless they may end with
   * it (`endPrograms`); agents always do.
   */
  async restSession(threadId: string, { endPrograms = false } = {}): Promise<boolean> {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined) return false;
    const facts = this.restFacts(runtime, threadId);
    if (endPrograms) facts.backgroundPending = runtime.backgroundAgents;
    if (!canRest(facts)) return false;
    runtime.isAtRest = true;
    await this.runner.closeSession(runtime);
    return true;
  }

  /** Rests every session quiet for at least `idleMs`; returns the ids it put to rest. */
  async restIdleSessions(nowMs: number, idleMs: number): Promise<string[]> {
    const due: string[] = [];
    for (const runtime of this.runtimes.values()) {
      const facts = {
        ...this.restFacts(runtime, runtime.threadId),
        lastActivityMs: runtime.lastActivityMs,
      };
      if (isIdleSessionDue(facts, nowMs, idleMs)) due.push(runtime.threadId);
    }
    const rested: string[] = [];
    for (const threadId of due) {
      if (await this.restSession(threadId)) rested.push(threadId);
    }
    return rested;
  }

  /** Ends the sessions of threads that were put away with something at work, once that is done. */
  async closePutAwaySessions(nowMs: number): Promise<void> {
    for (const runtime of [...this.runtimes.values()]) {
      const { hasSession, busy } = this.restFacts(runtime, runtime.threadId);
      // The CLI may be about to take up what its agents found.
      if (!hasSession || busy || nowMs - runtime.lastActivityMs < WAKE_GRACE_MS) continue;
      const thread = this.store.getThread(runtime.threadId);
      if (thread !== null && isPutAway(thread)) await this.runner.closeSession(runtime);
    }
  }

  /** The open sessions, with everything that decides whether one may rest before its time. */
  earlyRestFacts(): EarlyRestFacts[] {
    return [...this.runtimes.values()]
      .filter((runtime) => runtime.session !== null)
      .map((runtime) => ({
        ...this.restFacts(runtime, runtime.threadId),
        threadId: runtime.threadId,
        lastActivityMs: runtime.lastActivityMs,
        hasOpenRequest: this.store.listRequests(runtime.threadId, { status: "open" }).length > 0,
        hasStandingApproval: runtime.hasStandingApproval,
      }));
  }

  private restFacts(runtime: ThreadRuntime, threadId: string): SessionRestFacts {
    const thread = this.store.getThread(threadId);
    return {
      hasSession: runtime.session !== null,
      busy: this.isBusy(threadId) || runtime.starting !== null,
      backgroundPending: runtime.backgroundPending,
      canResume:
        runtime.session?.capabilities.supportsResume === true &&
        thread !== null &&
        // A session that still has to be told the conversation loses nothing when it closes.
        (thread.nativeSessionId !== null || runtime.sessionNeedsHistory),
    };
  }

  async deleteThreadRuntime(threadId: string): Promise<void> {
    const runtime = this.runtimes.get(threadId);
    if (runtime === undefined) return;
    runtime.deleted = true;
    this.runtimes.delete(threadId);
    this.resolveAndDropQueue(runtime);

    if (runtime.active !== null && !runtime.active.settled) {
      runtime.active.cancellingStartup = true;
      runtime.active.openAbort?.abort();
    }
    await this.runner.closeSession(runtime);
    await runtime.starting;
    if (runtime.active !== null && !runtime.active.settled) {
      this.runner.finishNow(runtime, runtime.active, "interrupted", null, true);
    }
    runtime.paragraphBuffer.clear();
    this.lateWrites.forget(threadId);
  }

  /** For what has happened to a chat already: a write that is refused now is made later. */
  writesOf(threadId: string): StoreWrites {
    return this.lateWrites.of(threadId);
  }

  /** What the owner has to know about a thread that cannot be saved for now. */
  unsavedNotice(threadId: string): ThreadItem | null {
    return this.lateWrites.unsavedNotice(threadId);
  }

  /** Saves the newest text of every running reply, thought and command; they go on afterwards. */
  saveRunning(): void {
    for (const { paragraphBuffer } of this.runtimes.values()) paragraphBuffer.flushAll();
  }

  shutdown(): Promise<void> {
    if (this.shutdownTask !== null) return this.shutdownTask;
    this.shuttingDown = true;
    const all = [...this.runtimes.values()];
    this.runtimes.clear();

    this.shutdownTask = Promise.allSettled(
      all.map(async (runtime) => {
        this.resolveAndDropQueue(runtime);
        if (runtime.active !== null && !runtime.active.settled) {
          runtime.active.cancellingStartup = true;
          runtime.active.openAbort?.abort();
        }
        await this.runner.closeSession(runtime);
        await runtime.starting;
        runtime.paragraphBuffer.clear();
      }),
    ).then((results) => {
      this.lateWrites.stop();
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length > 0) throw new AggregateError(errors, "Could not stop all thread sessions");
    });
    return this.shutdownTask;
  }

  private getOrCreateRuntime(threadId: string): ThreadRuntime {
    let runtime = this.runtimes.get(threadId);
    if (runtime === undefined) {
      runtime = {
        threadId,
        session: null,
        sessionProfileId: null,
        sessionCwd: null,
        sessionSystemPrompt: null,
        sessionMcpKey: "",
        sessionPinnedKey: "",
        sessionSettings: null,
        workingModel: null,
        sessionNeedsHistory: false,
        eventsTask: null,
        pendingForkNativeSessionId: null,
        active: null,
        queue: [],
        paragraphBuffer: new ParagraphBuffer({
          getMode: () => this.projects.getPreferences().streaming,
          onFlush: (runId, item) =>
            persistFlushedItem(this.lateWrites.of(threadId), threadId, runId, item),
          live: itemStreams(this.liveOutput, threadId),
          onFailedSave: (error) =>
            this.logger.error("could not save a running reply", { threadId, error }),
        }),
        starting: null,
        deleted: false,
        background: null,
        backgroundPending: 0,
        backgroundAgents: 0,
        itemRuns: new Map(),
        lastActivityMs: 0,
        hasStandingApproval: false,
        isAtRest: false,
        reopening: null,
      };
      this.runtimes.set(threadId, runtime);
    }
    return runtime;
  }

  private drainQueue(runtime: ThreadRuntime): void {
    const { threadId } = runtime;
    runGuarded(this.logger, "could not start the next turn", { threadId }, () => {
      this.lateWrites.make(threadId, () => this.startNext(runtime));
    });
  }

  /** Throws when the database refuses the start; the message then keeps its place in the queue. */
  private startNext(runtime: ThreadRuntime): void {
    if (runtime.starting !== null || runtime.active !== null || runtime.background !== null) return;
    if (runtime.deleted || this.shuttingDown) return;
    for (let next = runtime.queue[0]; next !== undefined; next = runtime.queue[0]) {
      const thread = this.store.getThread(runtime.threadId);
      const run = this.store.getRun(next.runId);
      const isThere = thread !== null && run !== null;
      if (isThere) this.queueStore.markStarting(thread.id, run.id, runtime.queue.length - 1);
      runtime.queue.shift();
      next.cleanupQueueAbort?.();
      if (isThere) {
        this.startTurn(runtime, thread, next);
        return;
      }
      next.resolveTeam?.(interruptedOutcome(next.runId));
    }
  }

  private startTurn(runtime: ThreadRuntime, thread: Thread, next: PendingRun): void {
    const { runId, teamOptions, resolveTeam } = next;
    const active = createActiveTurn(runId, thread.model, thread.mode, teamOptions, resolveTeam);
    runtime.active = active;
    const starting = Promise.resolve()
      .then(() => this.runner.startRun(runtime, next, active))
      .catch((error: unknown) => {
        this.logger.error("a turn could not be started", { runId, error });
        const failure = classifyRuntimeFailure(error, "Could not start the turn");
        this.runner.finishNow(runtime, active, "failed", failure);
      })
      .finally(() => {
        // A turn that restarted its session has put its own promise there.
        if (runtime.starting === starting) runtime.starting = null;
        if (runtime.queue.length > 0) this.drainQueue(runtime);
      });
    runtime.starting = starting;
  }

  private cancelPendingRuns(runtime: ThreadRuntime, cancelled: PendingRun[]): void {
    for (const pending of cancelled) pending.cleanupQueueAbort?.();
    const { threadId, queue } = runtime;
    const runIds = cancelled.map((pending) => pending.runId);
    this.lateWrites.make(threadId, () =>
      this.queueStore.cancelRuns(threadId, runIds, queue.length),
    );
    for (const pending of cancelled) {
      pending.resolveTeam?.(interruptedOutcome(pending.runId));
    }
  }

  private resolveAndDropQueue(runtime: ThreadRuntime): void {
    const queued = runtime.queue.splice(0);
    for (const pending of queued) {
      pending.cleanupQueueAbort?.();
      pending.resolveTeam?.(interruptedOutcome(pending.runId));
    }
  }
}

function messageKey(threadId: string, clientMessageId: string): string {
  return `${threadId}/${clientMessageId}`;
}

/** A turn is under way: one that was sent, or one the CLI started by itself. */
function isRunning(runtime: ThreadRuntime): boolean {
  return (runtime.active !== null && !runtime.active.settled) || runtime.background !== null;
}

function hasTurn(runtime: ThreadRuntime): boolean {
  return isRunning(runtime) || runtime.queue.length > 0;
}

function interruptedOutcome(runId: string): TeamTurnOutcome {
  return { runId, status: "interrupted", finalText: "", failure: null, tokens: null };
}
