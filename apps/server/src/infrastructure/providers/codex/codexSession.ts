import {
  ConflictError,
  ProviderError,
  ValidationError,
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type OpenSessionOptions,
  type PermissionMode,
  type ProviderProfile,
  type ProviderSession,
  type RequestDecision,
  type TurnInput,
} from "@chorus/core";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { CodexBackground } from "./codexBackground.js";
import { CodexEvents, isTurnNotification, turnResult, type WireTurn } from "./codexEvents.js";
import { codexFailure } from "./codexFailure.js";
import { CodexOpenRequests } from "./codexOpenRequests.js";
import { codexCapabilities, modelSettings, permissionSettings, turnInput } from "./codexOptions.js";
import { CodexProcess, type CodexFeature } from "./codexProcess.js";
import { CodexSubagents, type SubagentTurn } from "./codexSubagents.js";
import { CodexTerminals, stillRunningNotice } from "./codexTerminals.js";
import { CodexTurn, type TerminalStatus } from "./codexTurn.js";

const INTERRUPT_TIMEOUT_MS = 10_000;
const TERMINALS_TIMEOUT_MS = 5_000;

export interface CodexTimeouts {
  requestTimeoutMs?: number;
  interruptCompletionTimeoutMs?: number;
  commandEndTimeoutMs?: number;
}

export interface CodexStart {
  /** The MCP servers a lean session turns off by name; undefined for one that is not lean. */
  userMcpNames: readonly string[] | undefined;
  keepFeatures: readonly CodexFeature[];
}

export class CodexSession implements ProviderSession {
  readonly capabilities = codexCapabilities();
  readonly events: AsyncIterable<AdapterEvent>;
  private readonly output: CodexEvents;
  private readonly appServer: CodexProcess;
  private readonly terminals: CodexTerminals;
  private readonly subagents: CodexSubagents;
  private readonly background: CodexBackground;
  private active?: CodexTurn;
  private model: Required<ModelSelection>;
  private mode: PermissionMode;
  private closing?: Promise<void>;
  private dead = false;

  constructor(
    binary: string,
    private readonly profile: ProviderProfile,
    private readonly deps: AdapterDeps,
    private readonly options: OpenSessionOptions,
    start: CodexStart,
    private readonly timeouts: CodexTimeouts,
  ) {
    this.model = modelSettings(options.model);
    this.mode = options.mode;
    this.output = new CodexEvents(profile.id, deps, options);
    this.events = this.output.stream;
    this.appServer = new CodexProcess(binary, options.cwd, profile, deps, {
      lean: start.userMcpNames !== undefined,
      userMcpNames: start.userMcpNames,
      keepFeatures: start.keepFeatures,
      requestTimeoutMs: timeouts.requestTimeoutMs,
      handlers: {
        onNotification: (method, params) => this.notify(method, params),
        onRequest: (method, params, id) =>
          this.output.request(method, params, id, this.active, this.helperAsking(params)),
      },
    });
    // Not a `runtimeRequest`: a Codex that knows no terminals must keep its session.
    const ask = (method: string, params: Record<string, unknown>) =>
      this.appServer.peer.request(method, params, { timeoutMs: TERMINALS_TIMEOUT_MS });
    this.terminals = new CodexTerminals(
      (method, params) =>
        ask(`thread/backgroundTerminals/${method}`, { threadId: this.output.threadId, ...params }),
      timeouts.commandEndTimeoutMs,
    );
    this.subagents = new CodexSubagents({
      threadId: () => this.output.threadId,
      ask,
      newRequests: () => new CodexOpenRequests(this.deps, (event) => this.output.emit(event), true),
      onChange: () => this.background.count(),
      endTimeoutMs: timeouts.commandEndTimeoutMs,
    });
    this.background = new CodexBackground(
      (event) => this.output.emit(event),
      this.terminals,
      this.subagents,
    );
    void this.appServer.disconnected.then((failure) => this.disconnect(failure));
  }

  async initialize(): Promise<void> {
    const thread = await this.appServer.openThread(this.options, this.profile.id, this.deps.logger);
    if (this.dead || this.closing !== undefined || this.options.signal?.aborted)
      throw new ProviderError(
        this.appServer.transportFailure("Codex startup ended before the thread was ready"),
      );
    this.output.ready(thread);
  }

  nativeSessionId(): string | null {
    return this.output.threadId;
  }

  async startTurn(input: TurnInput): Promise<void> {
    const threadId = this.requireThread();
    if (this.active !== undefined) throw new ConflictError("Codex already has a running turn");
    const wireInput = turnInput(input);
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = permissionSettings(
      this.mode,
      this.profile.id,
    );
    const turn = new CodexTurn(
      this.deps,
      (event) => this.output.emit(event),
      this.model.effort,
      this.options.cwd,
    );
    this.active = turn;
    let wire: WireTurn;
    try {
      const response = turnResult.safeParse(
        await this.runtimeRequest("turn/start", {
          threadId,
          input: wireInput,
          clientUserMessageId: turn.expectEcho(input.text),
          ...this.model,
          approvalPolicy,
          approvalsReviewer,
          sandboxPolicy,
          summary: "none",
        }),
      );
      if (!response.success) {
        const failure = this.appServer.transportFailure("Malformed Codex turn/start response");
        this.disconnect(failure);
        throw new ProviderError(failure);
      }
      if (this.active !== turn) throw new ConflictError("Codex closed before accepting the turn");
      wire = response.data.turn;
    } catch (error) {
      const failure = turn.failure ?? codexFailure(error, this.output.quotaReset());
      if (this.active === turn) {
        this.active = undefined;
        turn.discard();
      }
      throw new ProviderError(failure);
    }
    turn.accept(wire.id);
    this.completeFromFrame(turn, wire);
  }

  async steer(input: TurnInput): Promise<void> {
    const threadId = this.requireThread();
    const turn = this.active;
    if (turn === undefined || turn.finalizing || turn.interrupted !== undefined)
      throw new ConflictError("Codex has no turn to steer");
    const wireInput = turnInput(input);
    const expectedTurnId = await turn.accepted;
    if (
      expectedTurnId === undefined ||
      this.active !== turn ||
      turn.finalizing ||
      turn.interrupted !== undefined
    )
      throw new ConflictError("Codex has no turn to steer");
    const clientUserMessageId = turn.expectEcho(input.text);
    try {
      await this.runtimeRequest("turn/steer", {
        threadId,
        expectedTurnId,
        input: wireInput,
        clientUserMessageId,
      });
    } catch (error) {
      turn.forgetEcho(clientUserMessageId);
      throw new ProviderError(codexFailure(error, this.output.quotaReset()));
    }
  }

  async interrupt({ turnOnly = false } = {}): Promise<void> {
    const turn = this.active;
    if (turn === undefined) return turnOnly ? undefined : this.background.stop();
    if (turn.finalizing) return;
    turn.interrupted ??= this.interruptTurn(turn);
    await turn.interrupted;
  }

  async respond(requestId: string, decision: RequestDecision): Promise<void> {
    const helper = this.subagents.holderOf(requestId);
    if (helper !== undefined && !this.isEnding(helper))
      return helper.requests.answer(requestId, decision);
    if (this.active === undefined) throw new ValidationError("Codex request is not open");
    this.active.respond(requestId, decision);
  }

  async setModel(model: ModelSelection): Promise<void> {
    this.requireThread();
    this.model = modelSettings(model);
  }

  async setMode(mode: PermissionMode): Promise<void> {
    permissionSettings(mode, this.profile.id);
    this.requireThread();
    this.mode = mode;
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  /** The subagent's turn that this request comes from; a stop also ends what it may ask. */
  private helperAsking(params: unknown): SubagentTurn | undefined {
    const helper = this.subagents.askerOf(params, this.active?.id);
    return helper === undefined || this.isEnding(helper) ? undefined : helper;
  }

  /** Stop reaches a subagent only after the turn it works for. */
  private isEnding(helper: SubagentTurn): boolean {
    const isStopped = this.active?.interrupted !== undefined;
    return !helper.canAsk || (isStopped && helper.rootTurnId === this.active?.id);
  }

  private async interruptTurn(turn: CodexTurn): Promise<void> {
    const turnId = await turn.accepted;
    if (turnId === undefined || this.active !== turn || turn.finalizing) return;
    try {
      await this.runtimeRequest(
        "turn/interrupt",
        { threadId: this.output.threadId, turnId },
        INTERRUPT_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof JsonRpcError && /no active turn to interrupt/i.test(error.message)) {
        void this.finishStopped(turn);
        return;
      }
      turn.interrupted = undefined;
      throw new ProviderError(codexFailure(error, this.output.quotaReset()));
    }
    if (this.active === turn && !turn.finalizing) {
      turn.waitForInterruptCompletion(
        this.timeouts.interruptCompletionTimeoutMs ?? INTERRUPT_TIMEOUT_MS,
        () => void this.finishStopped(turn),
      );
    }
  }

  /**
   * Codex goes on with a command whose turn was interrupted, and with its subagents, so both are
   * ended here. The turn stays active until that is known: files may be restored once it is over.
   */
  private async finishStopped(turn: CodexTurn, failure?: Failure): Promise<void> {
    if (this.active !== turn || turn.finalizing || turn.stopping) return;
    turn.stopping = true;
    turn.interrupted ??= Promise.resolve();
    turn.cancelRequests();
    const rootTurnId = turn.id ?? "";
    const [left] = await Promise.all([
      this.terminals.stop(turn.items),
      this.subagents.stop(rootTurnId),
    ]);
    if (this.active !== turn) return;
    const { agents, commands } = this.subagents.workOf(rootTurnId);
    if (left.length + commands.length + agents > 0)
      turn.notice(stillRunningNotice([...left, ...commands], agents));
    if (failure !== undefined) await this.finishFailed(turn, failure);
    else if (left.length === 0) this.finish(turn, "interrupted", true);
    else await this.finishWorked(turn, "interrupted");
  }

  private requireThread(): string {
    if (this.output.threadId === null || this.dead || this.closing !== undefined)
      throw new ConflictError("Codex session is closed");
    return this.output.threadId;
  }

  private async runtimeRequest(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    try {
      return await this.appServer.runtimeRequest(method, params, timeoutMs);
    } catch (error) {
      if (error instanceof ProviderError && error.failure.class === "transport_error")
        this.disconnect(error.failure);
      throw error;
    }
  }

  private notify(method: string, params: unknown): void {
    if (this.dead || this.closing !== undefined) return;
    const turn = this.active;
    if (this.subagents.receive(method, params, turn?.id)) return;
    if (this.background.receive(method, params)) return;
    // Codex can send turn notifications before answering turn/start.
    if (
      turn !== undefined &&
      turn.id === undefined &&
      isTurnNotification(method, params) &&
      turn.defer((accepted) => {
        if (accepted) this.notify(method, params);
      })
    )
      return;
    const completed = this.output.notify(method, params, turn, this.model.effort);
    if (turn !== undefined && completed !== undefined) this.completeFromFrame(turn, completed);
  }

  private completeFromFrame(turn: CodexTurn, wire: WireTurn): void {
    if (this.active !== turn || turn.finalizing) return;
    if (wire.status === "failed") {
      const failure =
        wire.error == null
          ? (turn.failure ?? codexFailure(undefined))
          : codexFailure(wire.error, this.output.quotaReset());
      if (turn.interrupted === undefined) void this.finishFailed(turn, failure);
      else void this.finishStopped(turn, failure);
    } else if (wire.status === "interrupted" || wire.status === "completed") {
      if (wire.status === "interrupted" || turn.interrupted !== undefined)
        void this.finishStopped(turn);
      else void this.finishWorked(turn, "completed");
    }
  }

  /** Ends a turn whose commands may have left something running, which goes on without it. */
  private async finishWorked(
    turn: CodexTurn,
    status: TerminalStatus,
    failure?: Failure,
  ): Promise<void> {
    turn.finalizing = true;
    turn.cancelRequests();
    const left =
      turn.items.runningCommands().length === 0
        ? undefined
        : await this.background.takeOver(turn.items);
    this.finish(turn, status, true, failure, left);
  }

  private async finishFailed(turn: CodexTurn, failure: Failure): Promise<void> {
    turn.finalizing = true;
    if (failure.class === "usage_limit" && failure.resetsAt === undefined) {
      try {
        const raw = await this.appServer.peer.request("account/rateLimits/read", null, {
          timeoutMs: 3000,
        });
        if (this.active === turn) this.output.updateQuota(raw, "cli-call");
      } catch {
        this.deps.logger.debug("Codex could not read quota after a usage-limit failure");
      }
      failure = { ...failure, resetsAt: this.output.quotaReset() };
    }
    await this.finishWorked(turn, "failed", failure);
  }

  private finish(
    turn: CodexTurn,
    status: TerminalStatus,
    reusable: boolean,
    failure?: Failure,
    background?: ReadonlySet<string>,
  ): void {
    if (this.active !== turn) return;
    this.active = undefined;
    if (turn.id === undefined) {
      turn.discard(failure);
      return;
    }
    this.output.start(turn);
    turn.settle(status, background);
    this.subagents.leave(turn.id);
    this.background.count();
    this.output.emit({
      type: "turn.terminal",
      status,
      failure,
      sessionReusable: reusable,
      tokens: turn.tokens,
    });
    if (reusable) this.output.sessionStatus("ready");
  }

  private disconnect(failure: Failure): void {
    if (this.dead || this.closing !== undefined) return;
    this.dead = true;
    this.background.end();
    if (this.active !== undefined) this.finish(this.active, "failed", false, failure);
    this.output.sessionStatus("error", failure.message);
    this.output.end();
    void this.appServer
      .close()
      .catch(() => this.deps.logger.debug("Codex app-server shutdown failed"));
  }

  private async shutdown(): Promise<void> {
    this.background.end();
    if (this.active !== undefined) this.finish(this.active, "interrupted", false);
    try {
      await this.appServer.close();
    } catch (error) {
      throw new ProviderError(codexFailure(error));
    } finally {
      if (!this.dead) this.output.sessionStatus("stopped");
      this.output.end();
    }
  }
}
