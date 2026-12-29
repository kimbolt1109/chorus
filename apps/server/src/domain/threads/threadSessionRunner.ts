import {
  ConflictError,
  isReadOnlyTeamRole,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
  type Failure,
  type McpServerSpec,
  type OpenSessionOptions,
  type ProviderSession,
  type Run,
  type Thread,
  type TurnInput,
  type TurnItem,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import { LOST_SESSION_CODE } from "@/domain/providers/lostSession.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { idleFailure, TurnIdleGuard, turnIdleLimits } from "@/domain/providers/turnIdleGuard.js";
import type { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import { quotedLength } from "@/lib/commandLine.js";
import { runGuarded } from "@/lib/guarded.js";
import type { Logger } from "@/lib/logger.js";
import { wellFormed } from "@/lib/wellFormed.js";

import { markNoteTold, owedNote } from "./fileRestore.js";
import type { FolderRestores } from "./folderRestores.js";
import type { LateWrites } from "./lateWrites.js";
import { isTeamHelper, startsLean, startsLight } from "./leanSession.js";
import type { ParagraphBuffer } from "./paragraphBuffer.js";
import { pastConversation } from "./pastConversation.js";
import { instructionRefusal, LIGHT_REFUSAL, unsentNotice } from "./restrictedTurn.js";
import { followReopening, reopeningOf, type SessionReopening } from "./sessionReopening.js";
import { forkParentMissingNotice, lostSessionNotice } from "./sessionNotices.js";
import {
  isPinnedLight,
  keepsPinnedSettings,
  matchSettings,
  pinnedSettingsKey,
  putBackRefused,
  recordTurnSettings,
  settingsOf,
  settleModel,
  type ModelInUse,
} from "./sessionSettings.js";
import { forkableParentSession } from "./threadFork.js";
import { withThreadHandoff } from "./threadHandoff.js";
import type { TeamTurnOptions, TeamTurnOutcome } from "./threadPorts.js";
import type { ThreadQueueStore } from "./threadQueueStore.js";
import { classifyRuntimeFailure } from "./threadRecovery.js";
import { dropRequests } from "./threadRequests.js";
import {
  applyAdapterEvent,
  createActiveTurn,
  noteProviderSession,
  persistFlushedItem,
  settleActiveTurn,
  showAgentsAtWork,
  type ActiveTurn,
  type TurnEventContext,
} from "./threadTurnEvents.js";
import {
  endAgentWork,
  followAgents,
  holdTeamTurn,
  isSelfStartedTurn,
  keepWithItsRun,
  noticeOfWorkEndedBy,
  releaseTurn,
  turnOf,
  untilBackgroundSettles,
  worksUnattended,
} from "./unattendedTurns.js";
import { firstMessageOf } from "./userMessages.js";

export interface PendingRun {
  runId: string;
  input: TurnInput;
  freshSession?: boolean;
  /** Its sender may not write, so the thread is checked again before this is sent. */
  withoutWriteAccess?: boolean;
  teamOptions?: TeamTurnOptions;
  resolveTeam?: (outcome: TeamTurnOutcome) => void;
  cleanupQueueAbort?: () => void;
}

export interface ThreadRuntime extends ModelInUse {
  session: ProviderSession | null;
  sessionCwd: string | null;
  sessionSystemPrompt: string | null;
  sessionMcpKey: string;
  sessionPinnedKey: string;
  sessionNeedsHistory: boolean;
  eventsTask: Promise<void> | null;
  pendingForkNativeSessionId: string | null;
  active: ActiveTurn | null;
  queue: PendingRun[];
  paragraphBuffer: ParagraphBuffer;
  starting: Promise<void> | null;
  deleted: boolean;
  /** A turn the CLI started by itself, such as a wake-up after background work. */
  background: ActiveTurn | null;
  /** Background work the provider last reported still running; blocks resting the session. */
  backgroundPending: number;
  /** How much of that work is agents, which a team turn waits for. */
  backgroundAgents: number;
  /** The run each subagent item of this session belongs to. */
  itemRuns: Map<string, string>;
  /** When the session last opened or produced an event, so the sweep can rest a quiet one. */
  lastActivityMs: number;
  /** The owner allowed something for the rest of this session, which ends with its process. */
  hasStandingApproval: boolean;
  /** The process was closed to rest, and no message has come since. */
  isAtRest: boolean;
  /** The session is coming back from rest and its tool has not answered yet. */
  reopening: SessionReopening | null;
}

export interface SessionRunnerDeps {
  store: Store;
  lateWrites: LateWrites;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  projects: ProjectServicePort;
  git: WorkspaceGit;
  restores: FolderRestores;
  queueStore: ThreadQueueStore;
  clock: () => string;
  newId: () => string;
  logger: Logger;
  isShuttingDown: () => boolean;
  /** Saves what readers see of the replies this run is still writing, in whichever thread. */
  saveShown: (run: Run) => void;
  onTurnSettled: (runtime: ThreadRuntime) => void;
  providerSessions?: ProviderSessionLedgerPort;
}

type SessionUpdated = Extract<AdapterEvent, { type: "session.updated" }>;

/** Resume the CLI's session, start a blank one, or start one that is told the conversation. */
type SessionStart = "resume" | "blank" | "replay";

/** Handles opening/reusing provider sessions, taking checkpoints, and consuming session.events. */
export class ThreadSessionRunner {
  constructor(private readonly deps: SessionRunnerDeps) {}

  async startRun(runtime: ThreadRuntime, pending: PendingRun, active: ActiveTurn): Promise<void> {
    if (pending.teamOptions?.signal !== undefined) {
      const signal = pending.teamOptions.signal;
      if (signal.aborted) {
        this.finishNow(runtime, active, "interrupted", null);
        return;
      }
      const onAbort = (): void => {
        this.interruptActive(runtime).catch((error: unknown) => {
          this.deps.logger.warn("a cancelled turn did not stop, so its session is closed", {
            threadId: runtime.threadId,
            runId: active.runId,
            error,
          });
          this.endAndClose(runtime, active, "interrupted", null);
        });
      };
      signal.addEventListener("abort", onAbort, { once: true });
      active.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    if (runtime.background !== null && !(await this.waitItsTurn(runtime, pending.runId, active))) {
      this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
      return;
    }

    let thread = this.deps.store.getThread(runtime.threadId);
    const run = this.deps.store.getRun(pending.runId);
    if (thread === null || run === null) {
      this.finishNow(runtime, active, "interrupted", null, true);
      return;
    }
    if (this.refuseUnsent(runtime, active, pending)) return;

    let cwd: string;
    try {
      cwd = this.deps.projects.resolveCwd(thread.projectId, thread.id);
    } catch (error) {
      this.finishNow(
        runtime,
        active,
        "failed",
        classifyRuntimeFailure(error, "Could not resolve thread working directory"),
      );
      return;
    }

    await this.deps.restores.untilDone(cwd);
    await this.takeCheckpointIfGitRepo(thread.id, run, cwd);
    // Its model or mode can have changed while the files were being saved.
    thread = this.deps.store.getThread(runtime.threadId) ?? thread;
    if (this.shouldCancel(runtime, active)) {
      this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
      return;
    }

    const start = pending.freshSession === true ? "blank" : "resume";
    const opening = this.openAndSend(runtime, thread, run, cwd, active, pending, start);
    active.restart = () => this.restartTurn(runtime, run, cwd, active, pending, opening);
    await opening;
  }

  private async openAndSend(
    runtime: ThreadRuntime,
    thread: Thread,
    run: Run,
    cwd: string,
    active: ActiveTurn,
    pending: PendingRun,
    start: SessionStart,
  ): Promise<void> {
    const systemPrompt = pending.teamOptions?.systemPromptAppend ?? null;
    const mcpKey = serializeMcpKey(pending.teamOptions?.mcpServers);
    let reused = start === "resume" && canReuseSession(runtime, thread, cwd, systemPrompt, mcpKey);

    try {
      if (!reused && runtime.session !== null) {
        const ended = noticeOfWorkEndedBy(run.id, runtime, this.deps.store);
        await this.closeSession(runtime);
        if (ended !== null && start === "resume") this.addNotice(runtime, thread, active, ended);
      }
      if (start === "blank" && thread.nativeSessionId !== null) {
        this.keepSessionId(thread.id, null);
      }
      if (this.shouldCancel(runtime, active)) {
        this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
        return;
      }

      let session = runtime.session;
      if (session === null) {
        session = await this.openFreshSession(
          runtime,
          start === "blank" ? { ...thread, nativeSessionId: null } : thread,
          run,
          cwd,
          active,
          pending.teamOptions,
          start,
        );
        reused = false;
      }
      if (this.shouldCancel(runtime, active)) {
        if (!reused) await this.closeSession(runtime);
        this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
        return;
      }

      let reopenable = reused;
      let replaceable = true;
      for (;;) {
        active.session = session;
        try {
          if (!(await this.sendWhenFree(runtime, session, thread, run, active, pending))) {
            this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
            return;
          }
          break;
        } catch (error) {
          const lost = replaceable && isLostSession(error);
          if (active.settled || active.cancellingStartup) throw error;
          if (!lost && !(reopenable && mayReopenAfter(error))) throw error;
          reopenable = false;
          // The end of the session being replaced must not end this turn with it.
          active.session = null;
          await this.closeSession(runtime);
          if (lost) {
            replaceable = false;
            this.forgetSession(runtime, thread, run, active);
          }
          // Its settings can have changed while the message waited.
          const latest = this.deps.store.getThread(thread.id) ?? thread;
          session = await this.openFreshSession(
            runtime,
            lost ? { ...latest, nativeSessionId: null } : latest,
            run,
            cwd,
            active,
            pending.teamOptions,
            lost ? "replay" : "resume",
          );
        }
      }

      if (!active.settled) {
        active.started = true;
        active.openAbort = null;
        if (this.shouldCancel(runtime, active)) {
          await interruptLiveSession(session, { turnOnly: true });
        } else {
          this.deps.lateWrites.make(thread.id, () =>
            this.deps.queueStore.markRunningIfStarting(thread.id),
          );
        }
      }
    } catch (error) {
      if (!active.settled) {
        if (this.shouldCancel(runtime, active)) {
          this.finishNow(runtime, active, "interrupted", null, runtime.deleted);
        } else {
          const failure = classifyRuntimeFailure(error, "Failed to start provider turn");
          this.finishNow(runtime, active, "failed", failure);
          if (!(error instanceof ValidationError) && !(error instanceof UnsupportedError)) {
            await this.closeSession(runtime);
          }
        }
      } else if (runtime.active === active) {
        runtime.active = null;
      }
    }
  }

  async interruptActive(runtime: ThreadRuntime): Promise<void> {
    const active = runtime.active?.settled === false ? runtime.active : null;
    const sent = active !== null && active.started && runtime.session !== null;
    if (active !== null && !sent) {
      active.cancellingStartup = true;
      active.openAbort?.abort();
    }
    if (active?.held === true) {
      // The CLI has no turn to interrupt; closing the session stops the agents still running.
      this.endAndClose(runtime, active, "interrupted", null);
    } else if ((sent || worksUnattended(runtime)) && runtime.session !== null) {
      // A turn can end by itself before this reaches the CLI.
      const turnOnly = sent || runtime.background !== null;
      await interruptLiveSession(runtime.session, { turnOnly });
    }
  }

  async closeSession(runtime: ThreadRuntime): Promise<void> {
    const session = runtime.session;
    const eventsTask = runtime.eventsTask;
    // Closing on purpose interrupts a turn the CLI started by itself; it did not fail.
    if (runtime.background !== null) runtime.background.cancellingStartup = true;
    detachSession(runtime);
    if (session !== null) {
      try {
        await session.close();
      } catch (error) {
        this.deps.logger.warn("error while closing provider session", {
          threadId: runtime.threadId,
          error,
        });
      }
    }
    if (eventsTask !== null) {
      await eventsTask.catch(() => undefined);
    }
  }

  finishNow(
    runtime: ThreadRuntime,
    active: ActiveTurn,
    status: "completed" | "interrupted" | "failed",
    failure: ReturnType<typeof classifyRuntimeFailure> | null,
    skipPersist = false,
  ): void {
    const ctx = this.eventContext(runtime, runtime.sessionProfileId ?? "");
    settleActiveTurn(ctx, active, { status, failure, tokens: null, skipPersist });
    releaseTurn(runtime, active);
  }

  /**
   * Ends, unsent, a turn that its sender may no longer ask for: the thread can have changed since
   * the message was queued. Called right before anything goes to the provider; `liveKey` names what
   * the session that takes it is pinned to.
   */
  private refuseUnsent(
    runtime: ThreadRuntime,
    active: ActiveTurn,
    pending: PendingRun,
    liveKey: string | null = null,
  ): boolean {
    if (pending.withoutWriteAccess !== true) return false;
    const isLight = liveKey !== null && isPinnedLight(liveKey);
    const refusal =
      instructionRefusal(this.deps.store, runtime.threadId) ?? (isLight ? LIGHT_REFUSAL : null);
    if (refusal === null) return false;
    applyAdapterEvent(this.eventContext(runtime, runtime.sessionProfileId ?? ""), active, {
      type: "item.updated",
      item: unsentNotice(active.runId, refusal),
    });
    this.finishNow(runtime, active, "interrupted", null);
    return true;
  }

  /** Ends a turn that will get no terminal event, and closes the session behind it. */
  private endAndClose(
    runtime: ThreadRuntime,
    active: ActiveTurn,
    status: "interrupted" | "failed",
    failure: Failure | null,
  ): void {
    if (active.settled) return;
    let closed = (): void => {};
    const closing = new Promise<void>((resolve) => {
      closed = resolve;
    });
    // Holds the queue until the old process is gone, unless a turn is already waiting its turn.
    if (runtime.active === null || runtime.active === active) runtime.starting = closing;
    this.finishNow(runtime, active, status, failure);
    void this.closeSession(runtime).finally(() => {
      closed();
      if (runtime.starting === closing) runtime.starting = null;
      this.drainNext(runtime);
    });
  }

  private watchForSilence(runtime: ThreadRuntime, active: ActiveTurn): void {
    active.idleGuard?.stop();
    active.idleGuard = new TurnIdleGuard(
      () => turnIdleLimits(this.deps.projects.getPreferences()),
      (silentMs) => this.endAndClose(runtime, active, "failed", idleFailure(silentMs)),
    );
  }

  /** The agents a held team turn waited for are done, and the CLI added nothing. */
  private acceptHeldTurn(runtime: ThreadRuntime, active: ActiveTurn): void {
    if (active.settled || active.held !== true) return;
    this.finishNow(runtime, active, "completed", null);
    this.drainNext(runtime);
  }

  private drainNext(runtime: ThreadRuntime): void {
    if (!runtime.deleted && !this.deps.isShuttingDown()) this.deps.onTurnSettled(runtime);
  }

  private openBackgroundTurn(runtime: ThreadRuntime, session: ProviderSession): void {
    const thread = this.deps.store.getThread(runtime.threadId);
    if (thread === null) return;
    const runId = this.deps.newId();
    this.deps.lateWrites.make(thread.id, () =>
      this.deps.queueStore.createBackgroundRun(thread, runId),
    );
    const turn = createActiveTurn(runId, thread.model, thread.mode);
    turn.session = session;
    turn.started = true;
    turn.openAbort = null;
    runtime.background = turn;
    this.watchForSilence(runtime, turn);
  }

  /** Waits behind a turn the CLI started by itself; false when this one was cancelled meanwhile. */
  private async waitItsTurn(
    runtime: ThreadRuntime,
    runId: string,
    active: ActiveTurn,
  ): Promise<boolean> {
    await untilBackgroundSettles(runtime);
    if (this.shouldCancel(runtime, active)) return false;
    const { threadId, queue } = runtime;
    this.deps.lateWrites.make(threadId, () =>
      this.deps.queueStore.markStarting(threadId, runId, queue.length),
    );
    return true;
  }

  private async sendWhenFree(
    runtime: ThreadRuntime,
    session: ProviderSession,
    thread: Thread,
    run: Run,
    active: ActiveTurn,
    pending: PendingRun,
  ): Promise<boolean> {
    for (;;) {
      if (runtime.background !== null) {
        active.idleGuard?.stop();
        // No CLI has this message yet, so it must not end with the session that turn may end.
        active.session = null;
        if (!(await this.waitItsTurn(runtime, run.id, active))) return false;
        if (runtime.session !== session) {
          await session.close().catch(() => undefined);
          throw new Error("The session ended before the message could be sent");
        }
        active.session = session;
      }
      if (!(await this.matchThreadSettings(runtime, session, active))) return false;
      if (this.shouldCancel(runtime, active)) return false;
      if (this.refuseUnsent(runtime, active, pending, runtime.sessionPinnedKey)) return false;
      this.watchForSilence(runtime, active);
      try {
        const input = this.inputAtStart(thread.id, pending);
        await this.sendToSession(runtime, session, thread, { ...run, input }, input);
        return true;
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        // Hands over the event of a turn the CLI started just before this one was sent.
        await new Promise((resolve) => setImmediate(resolve));
        if (runtime.background === null) throw error;
      }
    }
  }

  private inputAtStart(threadId: string, { runId, input, teamOptions }: PendingRun): TurnInput {
    if (teamOptions?.textAtStart === undefined) return input;
    const latest = { ...input, text: teamOptions.textAtStart() };
    this.deps.lateWrites.make(threadId, () =>
      this.deps.queueStore.recordInput(threadId, runId, latest),
    );
    return latest;
  }

  /** False when the CLI refused the thread's model or mode; that ended the turn, unsent. */
  private async matchThreadSettings(
    runtime: ThreadRuntime,
    session: ProviderSession,
    active: ActiveTurn,
  ): Promise<boolean> {
    const runs = runtime.sessionSettings;
    if (runs === null) return true;
    const { store, clock } = this.deps;
    const unitOfWork = this.deps.lateWrites.of(runtime.threadId);
    const refused = await matchSettings(session, runs, () => {
      const thread = store.getThread(runtime.threadId);
      return thread === null || this.shouldCancel(runtime, active) ? null : settingsOf(thread);
    });
    if (refused !== null) {
      putBackRefused({ unitOfWork, clock }, runtime.threadId, refused, runs);
      const failure = classifyRuntimeFailure(refused.error, "The CLI refused a setting");
      this.finishNow(runtime, active, "failed", failure);
      return false;
    }
    active.model = runs.model;
    active.mode = runs.mode;
    recordTurnSettings(unitOfWork, active.runId, runs);
    return true;
  }

  private async openFreshSession(
    runtime: ThreadRuntime,
    thread: Thread,
    run: Run,
    cwd: string,
    active: ActiveTurn,
    teamOptions?: TeamTurnOptions,
    start: SessionStart = "resume",
  ): Promise<ProviderSession> {
    const adapter = this.deps.providers.getAdapter(thread.profileId);
    const capabilities = adapter.capabilities();
    if (isReadOnlyTeamRole(thread.team?.role)) {
      if (thread.mode !== "plan") {
        throw new ConflictError("Reviewers and judges must remain in Plan mode");
      }
      if (!capabilities.permissionModes.includes("plan")) {
        throw new UnsupportedError("Read-only Plan mode", thread.profileId);
      }
    }
    const forkSource =
      start === "resume"
        ? (runtime.pendingForkNativeSessionId ??
          forkableParentSession(this.deps.store, thread, run))
        : null;

    let resume: OpenSessionOptions["resume"];
    if (forkSource !== null && capabilities.supportsFork) {
      resume = { nativeSessionId: forkSource, fork: true };
    } else if (
      start === "resume" &&
      thread.nativeSessionId !== null &&
      capabilities.supportsResume
    ) {
      resume = { nativeSessionId: thread.nativeSessionId, fork: false };
    }

    const openOptions: OpenSessionOptions = {
      cwd,
      model: thread.model,
      mode: thread.mode,
      ...(resume === undefined ? {} : { resume }),
      ...(teamOptions?.systemPromptAppend === undefined
        ? {}
        : { systemPromptAppend: teamOptions.systemPromptAppend }),
      ...(teamOptions?.mcpServers === undefined ? {} : { mcpServers: teamOptions.mcpServers }),
      ...(active.openAbort === null ? {} : { signal: active.openAbort.signal }),
      ...(startsLean(thread.team?.role, this.deps.projects.getPreferences().leanTeamAgents)
        ? { lean: true, keepUserSettings: true }
        : {}),
      ...(startsLight(thread, capabilities)
        ? { lean: true, keepUserSettings: true, keepProjectServers: true }
        : {}),
      ...(isTeamHelper(thread.team?.role) ? { disableMemory: true } : {}),
      // A reviewer starts in the worker's folder, where the worker can write hooks.
      ...(isReadOnlyTeamRole(thread.team?.role) || teamOptions?.disableHooks === true
        ? { disableHooks: true }
        : {}),
      // A task folder is thrown away, so an "always" saved there would only dirty the work.
      ...(thread.team !== null && thread.worktree !== null ? { sessionGrantsOnly: true } : {}),
    };

    await teamOptions?.beforeOpen?.();
    let session: ProviderSession;
    try {
      session = await adapter.open(openOptions);
    } catch (error) {
      if (resume === undefined || !isLostSession(error)) throw error;
      this.forgetSession(runtime, thread, run, active);
      const gone = { ...thread, nativeSessionId: null };
      return this.openFreshSession(runtime, gone, run, cwd, active, teamOptions, "replay");
    }
    runtime.lastActivityMs = Date.parse(this.deps.clock());
    runtime.session = session;
    runtime.sessionProfileId = thread.profileId;
    runtime.sessionCwd = cwd;
    runtime.sessionSystemPrompt = teamOptions?.systemPromptAppend ?? null;
    runtime.sessionMcpKey = serializeMcpKey(teamOptions?.mcpServers);
    runtime.sessionPinnedKey = pinnedSettingsKey(session.capabilities, thread);
    runtime.sessionSettings = settingsOf(thread);
    runtime.sessionNeedsHistory =
      start !== "blank" &&
      resume === undefined &&
      (thread.team === null || capabilities.forgetsBetweenTurns === true);
    runtime.pendingForkNativeSessionId = null;
    runtime.reopening = reopeningOf(runtime, {
      runId: run.id,
      tool: adapter.profile.kind,
      resumed: resume !== undefined,
    });
    runtime.isAtRest = false;
    active.session = session;
    active.resumed = resume !== undefined;

    const nativeId = session.nativeSessionId();
    if (nativeId !== null) {
      noteProviderSession(this.eventContext(runtime, thread.profileId), nativeId);
      if (nativeId !== thread.nativeSessionId && !awaitsHistory(runtime, session)) {
        this.keepSessionId(thread.id, nativeId);
      }
    }

    if (
      runtime.sessionNeedsHistory &&
      pastConversation(this.deps.store, thread, run.id).parentMissing
    ) {
      this.addNotice(runtime, thread, active, forkParentMissingNotice(run.id));
    }

    runtime.eventsTask = this.consumeEvents(runtime, session, thread.profileId);
    return session;
  }

  private async sendToSession(
    runtime: ThreadRuntime,
    session: ProviderSession,
    thread: Thread,
    run: Run,
    input: TurnInput,
  ): Promise<void> {
    const { supportsSteer, forgetsBetweenTurns, turnTextLimit } = session.capabilities;
    const writes = this.deps.lateWrites.of(thread.id);
    const { note, lead } = owedNote(this.deps.store, thread.id, input, turnTextLimit);
    if (runtime.sessionNeedsHistory) {
      // The threads before a fork can be at work, and what they say is read from the store.
      const { inherited } = pastConversation(this.deps.store, thread, run.id);
      for (const turn of inherited) this.deps.saveShown(turn);
    }
    const payload = runtime.sessionNeedsHistory
      ? withThreadHandoff(this.deps.store, thread, run.id, input, {
          folder: runtime.sessionCwd,
          textLimit: turnTextLimit === undefined ? undefined : turnTextLimit - quotedLength(lead),
        })
      : input;
    if (supportsSteer) {
      const first = firstMessageOf(run.id, run.input);
      persistFlushedItem(writes, thread.id, run.id, first);
    }
    const wasUntold = awaitsHistory(runtime, session);
    await session.startTurn({ ...payload, text: wellFormed(`${lead}${payload.text}`) });
    if (runtime.session === session) {
      runtime.sessionNeedsHistory = forgetsBetweenTurns === true;
      const nativeId = session.nativeSessionId();
      if (wasUntold && nativeId !== null) this.keepSessionId(thread.id, nativeId);
    }
    if (note !== null) markNoteTold(writes, thread.id, note);
  }

  private async consumeEvents(
    runtime: ThreadRuntime,
    session: ProviderSession,
    sessionProfileId: string,
  ): Promise<void> {
    let streamError: unknown;
    const asked = new Set<string>();
    const { itemRuns } = runtime;
    try {
      for await (const event of session.events) {
        if (runtime.deleted || runtime.session !== session) break;
        const activityMs = Date.parse(this.deps.clock());
        if (Number.isFinite(activityMs)) runtime.lastActivityMs = activityMs;
        this.logReopening(runtime, event);
        if (event.type === "background.updated") {
          runtime.backgroundPending = event.pendingCount;
          runtime.backgroundAgents = event.agentCount ?? event.pendingCount;
        }
        if (event.type === "turn.started" && isSelfStartedTurn(runtime, session, event)) {
          this.openBackgroundTurn(runtime, session);
        }
        if (event.type === "request.opened") asked.add(event.request.id);
        const active = turnOf(runtime, session);
        const ctx = this.eventContext(runtime, sessionProfileId);
        const accept = (): void => {
          if (active !== null) this.acceptHeldTurn(runtime, active);
        };
        if (active !== null) {
          active.idleGuard?.observe(event);
          followAgents(runtime, active, event, accept);
        }
        if (event.type === "item.updated" && keepWithItsRun(runtime, active, event.item)) continue;
        const isUntold = event.type === "session.updated" && awaitsHistory(runtime, session);
        const terminal = applyAdapterEvent(ctx, active, isUntold ? withoutId(ctx, event) : event);
        if (terminal !== null && active !== null) {
          if (active.resumed === true && terminal.failure?.code === LOST_SESSION_CODE) {
            // The CLI did no work, so this turn can start over on a new session.
            active.resumed = false;
            active.session = null;
            detachSession(runtime);
            void session.close().catch(() => undefined);
            active.restart?.();
            return;
          }
          if (holdTeamTurn(runtime, active, terminal, accept)) continue;
          settleActiveTurn(ctx, active, {
            status: terminal.status,
            failure: terminal.failure,
            tokens: terminal.tokens,
            keepRequests: terminal.sessionReusable && runtime.backgroundPending > 0,
          });
          settleModel(ctx, runtime, terminal);
          releaseTurn(runtime, active);
          if (!terminal.sessionReusable && runtime.session === session) {
            detachSession(runtime);
            void session.close().catch((err: unknown) => {
              this.deps.logger.warn("failed to close non-reusable session", {
                threadId: runtime.threadId,
                error: err,
              });
            });
          }
          if (!runtime.deleted && !this.deps.isShuttingDown()) {
            this.deps.onTurnSettled(runtime);
          }
        } else if (
          event.type === "session.updated" &&
          event.status === "error" &&
          active === null
        ) {
          if (runtime.session === session) {
            detachSession(runtime);
            void session.close().catch(() => undefined);
          }
        }
      }
    } catch (error) {
      streamError = error;
      this.deps.logger.warn("the events of a provider session broke off", {
        threadId: runtime.threadId,
        error,
      });
    } finally {
      if (runtime.session === session) detachSession(runtime);
      if (!runtime.deleted) {
        const turn = runtime.background ?? runtime.active;
        this.tidy(runtime, () => {
          dropRequests(this.eventContext(runtime, sessionProfileId), turn, asked);
        });
      }
      const unfinished = [runtime.background, runtime.active].filter(
        (turn): turn is ActiveTurn => turn !== null && !turn.settled && turn.session === session,
      );
      for (const turn of unfinished) {
        const ctx = this.eventContext(runtime, sessionProfileId);
        if (runtime.deleted) {
          settleActiveTurn(ctx, turn, {
            status: "interrupted",
            failure: null,
            tokens: null,
            skipPersist: true,
          });
        } else if (turn.cancellingStartup || this.deps.isShuttingDown()) {
          settleActiveTurn(ctx, turn, { status: "interrupted", failure: null, tokens: null });
        } else {
          const failure = classifyRuntimeFailure(
            streamError,
            "Provider session ended unexpectedly before completing the turn",
          );
          settleActiveTurn(ctx, turn, { status: "failed", failure, tokens: null });
        }
        releaseTurn(runtime, turn);
      }
      if (!runtime.deleted) {
        this.tidy(runtime, () => {
          const ctx = this.eventContext(runtime, sessionProfileId);
          // None, unless the session that took this one's place has reported some by now.
          showAgentsAtWork(ctx, runtime.backgroundAgents);
          endAgentWork(ctx, new Set(itemRuns.values()));
        });
      }
      if (unfinished.length > 0) {
        void session.close().catch(() => undefined);
        this.drainNext(runtime);
      }
    }
  }

  /** Clears up after a session. A fault in that must not keep its turns from ending. */
  private tidy({ threadId }: ThreadRuntime, work: () => void): void {
    runGuarded(this.deps.logger, "could not clear up after a session", { threadId }, work);
  }

  /** One line per session that came back from rest, once its tool has answered. */
  private logReopening(runtime: ThreadRuntime, event: AdapterEvent): void {
    const { reopening, threadId } = runtime;
    if (reopening === null) return;
    const queuedAt = this.deps.store.getRun(reopening.runId)?.queuedAt;
    const sinceSentMs = Date.parse(this.deps.clock()) - Date.parse(queuedAt ?? "");
    const times = followReopening(reopening, event, sinceSentMs);
    if (times === null) return;
    runtime.reopening = null;
    this.deps.logger.info("a session came back from rest", { threadId, ...times });
  }

  /** Runs the turn again after the CLI said the session it resumed does not exist. */
  private restartTurn(
    runtime: ThreadRuntime,
    run: Run,
    cwd: string,
    active: ActiveTurn,
    pending: PendingRun,
    opening: Promise<void>,
  ): void {
    const restart = (async () => {
      await opening;
      const thread = this.deps.store.getThread(runtime.threadId);
      if (thread === null || active.settled || runtime.active !== active) return;
      this.forgetSession(runtime, thread, run, active);
      active.started = false;
      active.openAbort = new AbortController();
      const gone = { ...thread, nativeSessionId: null };
      await this.openAndSend(runtime, gone, run, cwd, active, pending, "replay");
    })().catch((error: unknown) => {
      const failure = classifyRuntimeFailure(error, "Failed to start a new provider session");
      this.finishNow(runtime, active, "failed", failure);
    });
    runtime.starting = restart;
    void restart.finally(() => {
      if (runtime.starting === restart) runtime.starting = null;
      // A replacement that failed or was interrupted ends no turn through events: run what is queued.
      if (runtime.active === null && !runtime.deleted && !this.deps.isShuttingDown()) {
        this.deps.onTurnSettled(runtime);
      }
    });
  }

  /** Drops a session ID the CLI no longer has and says so in the thread. */
  private forgetSession(
    runtime: ThreadRuntime,
    thread: Thread,
    run: Run,
    active: ActiveTurn,
  ): void {
    this.keepSessionId(thread.id, null);
    runtime.pendingForkNativeSessionId = null;
    const { inherited, own } = pastConversation(this.deps.store, thread, run.id);
    const told = thread.team === null && inherited.length + own.length > 0;
    this.addNotice(runtime, thread, active, lostSessionNotice(run.id, told));
  }

  private keepSessionId(threadId: string, nativeSessionId: string | null): void {
    this.deps.lateWrites.make(threadId, () =>
      this.deps.queueStore.persistNativeSessionId(threadId, nativeSessionId),
    );
  }

  private addNotice(
    runtime: ThreadRuntime,
    thread: Thread,
    active: ActiveTurn,
    item: TurnItem,
  ): void {
    applyAdapterEvent(this.eventContext(runtime, thread.profileId), active, {
      type: "item.updated",
      item,
    });
  }

  private async takeCheckpointIfGitRepo(threadId: string, run: Run, cwd: string): Promise<void> {
    try {
      if (!(await this.deps.git.isRepository(cwd))) return;
      const refName = `${threadId}/${run.id}`;
      await this.deps.git.createCheckpoint(
        cwd,
        refName,
        `chorus checkpoint before run ${run.ordinal}`,
      );
      this.deps.lateWrites.make(threadId, () =>
        this.deps.queueStore.recordCheckpoint(threadId, run.id, refName),
      );
    } catch (error) {
      this.deps.logger.warn("could not create pre-run git checkpoint", {
        threadId,
        runId: run.id,
        error,
      });
    }
  }

  private shouldCancel(runtime: ThreadRuntime, active: ActiveTurn): boolean {
    return active.cancellingStartup || runtime.deleted || this.deps.isShuttingDown();
  }

  private eventContext(runtime: ThreadRuntime, sessionProfileId: string): TurnEventContext {
    return {
      threadId: runtime.threadId,
      sessionProfileId,
      store: this.deps.store,
      unitOfWork: this.deps.lateWrites.of(runtime.threadId),
      liveOutput: this.deps.liveOutput,
      providers: this.deps.providers,
      paragraphBuffer: runtime.paragraphBuffer,
      clock: this.deps.clock,
      logger: this.deps.logger,
      getQueuedCount: () => runtime.queue.length,
      ...(this.deps.providerSessions === undefined
        ? {}
        : { providerSessions: this.deps.providerSessions }),
    };
  }
}

/**
 * Whether a session has yet to be told what was said before it. Its id stays out of the thread until
 * then: a session that is resumed counts as knowing everything.
 */
function awaitsHistory(runtime: ThreadRuntime, { capabilities }: ProviderSession): boolean {
  return runtime.sessionNeedsHistory && capabilities.forgetsBetweenTurns !== true;
}

function withoutId(ctx: TurnEventContext, event: SessionUpdated): SessionUpdated {
  if (event.nativeSessionId !== undefined) noteProviderSession(ctx, event.nativeSessionId);
  return { ...event, nativeSessionId: undefined };
}

function isLostSession(error: unknown): boolean {
  return classifyRuntimeFailure(error, "").code === LOST_SESSION_CODE;
}

/** A refusal of what was asked would only be repeated by a new session. */
function mayReopenAfter(error: unknown): boolean {
  return !(error instanceof ValidationError) && !(error instanceof UnsupportedError);
}

export async function interruptLiveSession(
  session: ProviderSession,
  options: { turnOnly: boolean },
): Promise<void> {
  if (session.capabilities.supportsInterrupt) {
    await session.interrupt(options);
  } else {
    await session.close();
  }
}

function detachSession(runtime: ThreadRuntime): void {
  runtime.hasStandingApproval = false;
  runtime.backgroundPending = 0;
  runtime.backgroundAgents = 0;
  runtime.itemRuns = new Map();
  runtime.session = null;
  runtime.sessionProfileId = null;
  runtime.sessionCwd = null;
  runtime.sessionSystemPrompt = null;
  runtime.sessionMcpKey = "";
  runtime.sessionPinnedKey = "";
  runtime.sessionSettings = null;
  runtime.sessionNeedsHistory = false;
  runtime.eventsTask = null;
}

function canReuseSession(
  runtime: ThreadRuntime,
  thread: Thread,
  cwd: string,
  systemPrompt: string | null,
  mcpKey: string,
): boolean {
  return (
    runtime.session !== null &&
    runtime.pendingForkNativeSessionId === null &&
    runtime.sessionProfileId === thread.profileId &&
    runtime.sessionCwd === cwd &&
    runtime.sessionSystemPrompt === systemPrompt &&
    runtime.sessionMcpKey === mcpKey &&
    keepsPinnedSettings(
      runtime.session.capabilities,
      {
        pinnedKey: runtime.sessionPinnedKey,
        hasBackgroundWork: runtime.backgroundPending > 0,
      },
      thread,
    )
  );
}

function serializeMcpKey(servers?: McpServerSpec[]): string {
  if (servers === undefined || servers.length === 0) return "";
  return JSON.stringify(servers);
}
