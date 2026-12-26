import {
  ConflictError,
  isReadOnlyTeamRole,
  UnsupportedError,
  ValidationError,
  type McpServerSpec,
  type OpenSessionOptions,
  type ProviderCapabilities,
  type ProviderSession,
  type Run,
  type Thread,
  type TurnInput,
} from "@chorus/core";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import type { ProjectServicePort } from "@/domain/projects/projectPorts.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { LiveOutputHub } from "@/domain/streams/liveOutput.js";
import type { UnitOfWork } from "@/domain/streams/unitOfWork.js";
import type { ProviderSessionLedgerPort } from "@/domain/usage/usageSummaryPort.js";
import type { Logger } from "@/lib/logger.js";

import { startsLean } from "./leanSession.js";
import type { ParagraphBuffer } from "./paragraphBuffer.js";
import { withThreadHandoff } from "./threadHandoff.js";
import type { TeamTurnOptions, TeamTurnOutcome } from "./threadPorts.js";
import type { ThreadQueueStore } from "./threadQueueStore.js";
import { classifyRuntimeFailure } from "./threadRecovery.js";
import {
  applyAdapterEvent,
  noteProviderSession,
  settleActiveTurn,
  type ActiveTurn,
  type TurnEventContext,
} from "./threadTurnEvents.js";

export interface PendingRun {
  runId: string;
  input: TurnInput;
  freshSession?: boolean;
  teamOptions?: TeamTurnOptions;
  resolveTeam?: (outcome: TeamTurnOutcome) => void;
  cleanupQueueAbort?: () => void;
}

export interface ThreadRuntime {
  threadId: string;
  session: ProviderSession | null;
  sessionProfileId: string | null;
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
  /** Background work the provider last reported still running; blocks resting the session. */
  backgroundPending: number;
  /** When the session last opened or produced an event, so the sweep can rest a quiet one. */
  lastActivityMs: number;
}

export interface SessionRunnerDeps {
  store: Store;
  unitOfWork: UnitOfWork;
  liveOutput: LiveOutputHub;
  providers: ProviderRegistryPort;
  projects: ProjectServicePort;
  git: WorkspaceGit;
  queueStore: ThreadQueueStore;
  clock: () => string;
  logger: Logger;
  isShuttingDown: () => boolean;
  onTurnSettled: (runtime: ThreadRuntime) => void;
  providerSessions?: ProviderSessionLedgerPort;
}

/** The failure code an adapter gives when the CLI no longer has the session it was asked for. */
const LOST_SESSION = "resume_target_not_found";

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
        void this.interruptActive(runtime);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      active.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    const thread = this.deps.store.getThread(runtime.threadId);
    const run = this.deps.store.getRun(pending.runId);
    if (thread === null || run === null) {
      this.finishNow(runtime, active, "interrupted", null, true);
      return;
    }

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

    await this.takeCheckpointIfGitRepo(thread.id, run, cwd);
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
        await this.closeSession(runtime);
      }
      if (start === "blank" && thread.nativeSessionId !== null) {
        this.deps.queueStore.persistNativeSessionId(thread.id, null);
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

      active.session = session;
      try {
        await this.sendToSession(runtime, session, thread, run, pending.input);
      } catch (error) {
        if (
          reused &&
          !active.settled &&
          !active.cancellingStartup &&
          !(error instanceof ValidationError) &&
          !(error instanceof UnsupportedError)
        ) {
          await this.closeSession(runtime);
          session = await this.openFreshSession(
            runtime,
            thread,
            run,
            cwd,
            active,
            pending.teamOptions,
          );
          active.session = session;
          await this.sendToSession(runtime, session, thread, run, pending.input);
        } else {
          throw error;
        }
      }

      if (!active.settled) {
        active.started = true;
        active.openAbort = null;
        if (this.shouldCancel(runtime, active)) {
          await interruptLiveSession(session);
        } else {
          this.deps.queueStore.markRunningIfStarting(thread.id);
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
    const active = runtime.active;
    if (active === null || active.settled) return;
    if (active.started && runtime.session !== null) {
      await interruptLiveSession(runtime.session);
    } else {
      active.cancellingStartup = true;
      active.openAbort?.abort();
    }
  }

  async closeSession(runtime: ThreadRuntime): Promise<void> {
    const session = runtime.session;
    const eventsTask = runtime.eventsTask;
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
    if (runtime.active === active) runtime.active = null;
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
        ? (runtime.pendingForkNativeSessionId ?? this.inferPendingFork(thread, run))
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
        ? { lean: true }
        : {}),
      // A reviewer starts in the worker's folder, where the worker can write hooks.
      ...(isReadOnlyTeamRole(thread.team?.role) || teamOptions?.disableHooks === true
        ? { disableHooks: true }
        : {}),
      // A task folder is thrown away, so an "always" saved there would only dirty the work.
      ...(thread.team !== null && thread.worktree !== null ? { sessionGrantsOnly: true } : {}),
    };

    let session: ProviderSession;
    try {
      session = await adapter.open(openOptions);
    } catch (error) {
      if (resume === undefined || classifyRuntimeFailure(error, "").code !== LOST_SESSION) {
        throw error;
      }
      this.forgetSession(runtime, thread, active);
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
    runtime.sessionNeedsHistory = start !== "blank" && resume === undefined && thread.team === null;
    runtime.pendingForkNativeSessionId = null;
    active.session = session;
    active.resumed = resume !== undefined;

    const nativeId = session.nativeSessionId();
    if (nativeId !== null) {
      noteProviderSession(this.eventContext(runtime, thread.profileId), nativeId);
      if (nativeId !== thread.nativeSessionId) {
        this.deps.queueStore.persistNativeSessionId(thread.id, nativeId);
      }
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
    const payload = runtime.sessionNeedsHistory
      ? withThreadHandoff(this.deps.store, thread, run.ordinal, input)
      : input;
    await session.startTurn(payload);
    if (runtime.session === session) runtime.sessionNeedsHistory = false;
  }

  private async consumeEvents(
    runtime: ThreadRuntime,
    session: ProviderSession,
    sessionProfileId: string,
  ): Promise<void> {
    let streamError: unknown;
    try {
      for await (const event of session.events) {
        if (runtime.deleted || runtime.session !== session) break;
        const activityMs = Date.parse(this.deps.clock());
        if (Number.isFinite(activityMs)) runtime.lastActivityMs = activityMs;
        if (event.type === "background.updated") runtime.backgroundPending = event.pendingCount;
        const active = runtime.active?.session === session ? runtime.active : null;
        const ctx = this.eventContext(runtime, sessionProfileId);
        const terminal = applyAdapterEvent(ctx, active, event);
        if (terminal !== null && active !== null) {
          if (active.resumed === true && terminal.failure?.code === LOST_SESSION) {
            // The CLI did no work, so this turn can start over on a new session.
            active.resumed = false;
            active.session = null;
            detachSession(runtime);
            void session.close().catch(() => undefined);
            active.restart?.();
            return;
          }
          settleActiveTurn(ctx, active, {
            status: terminal.status,
            failure: terminal.failure,
            tokens: terminal.tokens,
          });
          if (runtime.active === active) runtime.active = null;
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
    } finally {
      if (runtime.session === session) detachSession(runtime);
      const active = runtime.active;
      if (active !== null && !active.settled && active.session === session) {
        const ctx = this.eventContext(runtime, sessionProfileId);
        if (runtime.deleted) {
          settleActiveTurn(ctx, active, {
            status: "interrupted",
            failure: null,
            tokens: null,
            skipPersist: true,
          });
        } else if (active.cancellingStartup || this.deps.isShuttingDown()) {
          settleActiveTurn(ctx, active, { status: "interrupted", failure: null, tokens: null });
        } else {
          const failure = classifyRuntimeFailure(
            streamError,
            "Provider session ended unexpectedly before completing the turn",
          );
          settleActiveTurn(ctx, active, { status: "failed", failure, tokens: null });
        }
        if (runtime.active === active) runtime.active = null;
        void session.close().catch(() => undefined);
        if (!runtime.deleted && !this.deps.isShuttingDown()) {
          this.deps.onTurnSettled(runtime);
        }
      }
    }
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
      this.forgetSession(runtime, thread, active);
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
  private forgetSession(runtime: ThreadRuntime, thread: Thread, active: ActiveTurn): void {
    this.deps.queueStore.persistNativeSessionId(thread.id, null);
    runtime.pendingForkNativeSessionId = null;
    const told = thread.team === null ? " with the conversation so far" : "";
    applyAdapterEvent(this.eventContext(runtime, thread.profileId), active, {
      type: "item.updated",
      item: {
        id: `lost-session-${active.runId}`,
        type: "notice",
        status: "completed",
        level: "warning",
        text: `The earlier session could not be resumed, so a new one was started${told}.`,
      },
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
      this.deps.queueStore.recordCheckpoint(threadId, run.id, refName);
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

  private inferPendingFork(thread: Thread, run: Run): string | null {
    if (
      thread.scratch ||
      thread.nativeSessionId !== null ||
      thread.parent?.kind !== "fork" ||
      run.ordinal !== 1
    ) {
      return null;
    }
    const parent = this.deps.store.getThread(thread.parent.threadId);
    if (parent === null || parent.scratch) return null;
    return parent.profileId === thread.profileId ? parent.nativeSessionId : null;
  }

  private eventContext(runtime: ThreadRuntime, sessionProfileId: string): TurnEventContext {
    return {
      threadId: runtime.threadId,
      sessionProfileId,
      store: this.deps.store,
      unitOfWork: this.deps.unitOfWork,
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

export async function interruptLiveSession(session: ProviderSession): Promise<void> {
  if (session.capabilities.supportsInterrupt) {
    await session.interrupt();
  } else {
    await session.close();
  }
}

function detachSession(runtime: ThreadRuntime): void {
  runtime.backgroundPending = 0;
  runtime.session = null;
  runtime.sessionProfileId = null;
  runtime.sessionCwd = null;
  runtime.sessionSystemPrompt = null;
  runtime.sessionMcpKey = "";
  runtime.sessionPinnedKey = "";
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
    runtime.sessionPinnedKey === pinnedSettingsKey(runtime.session.capabilities, thread)
  );
}

/** The settings a live session cannot change; a different value needs a new session. */
function pinnedSettingsKey(capabilities: ProviderCapabilities, thread: Thread): string {
  return JSON.stringify([
    // Full access can only be had from the start, so a session opened without it cannot switch to it.
    capabilities.supportsModeSwitch ? thread.mode === "full" : thread.mode,
    capabilities.supportsModelSwitch ? null : thread.model,
  ]);
}

function serializeMcpKey(servers?: McpServerSpec[]): string {
  if (servers === undefined || servers.length === 0) return "";
  return JSON.stringify(servers);
}
