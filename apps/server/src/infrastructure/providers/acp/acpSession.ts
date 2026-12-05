import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type OpenSessionOptions,
  type PermissionMode,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderSession,
  type RequestDecision,
  type TurnInput,
} from "@chorus/core";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import { JsonRpcPeer } from "@/infrastructure/process/jsonRpcPeer.js";
import { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import type { AcpFlavor, ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import {
  explainStartupFailure,
  performHandshake,
  readyEvent,
  type SelectionKeeper,
} from "@/infrastructure/providers/acp/acpHandshake.js";
import { InboundRouter } from "@/infrastructure/providers/acp/acpInbound.js";
import { PromptResultSchema, type AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import {
  SETTLE_FAILED,
  SETTLE_INTERRUPTED,
  failureForPromptError,
  finishEvents,
  planFinish,
  tokensFromResult,
  type TurnFinish,
  type TurnOutcome,
} from "@/infrastructure/providers/acp/acpOutcome.js";
import { buildPromptBlocks } from "@/infrastructure/providers/acp/acpPrompt.js";
import { createActiveTurn, type ActiveTurn } from "@/infrastructure/providers/acp/acpTurn.js";
import type { AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

export interface AcpSessionInit {
  profile: ProviderProfile;
  deps: AdapterDeps;
  flavor: AcpFlavor;
  proc: CliProcess;
  timeouts: AcpTimeouts;
}

type Phase = "starting" | "ready" | "closing" | "closed";

const NEVER_MS = 2_147_483_647;
const STDERR_TAIL_CHARS = 1500;

/** One agent process, one ACP session. Events are whole-entity snapshots; see ProviderSession. */
export class AcpSession implements ProviderSession {
  capabilities: ProviderCapabilities;
  readonly events: AsyncIterable<AdapterEvent>;

  private readonly queue = new AsyncQueue<AdapterEvent>();
  private readonly peer: JsonRpcPeer;
  private readonly desk: ApprovalDesk;
  private readonly log: AdapterDeps["logger"];
  private phase: Phase = "starting";
  private sessionId: string | null = null;
  private agent: AgentFacts | null = null;
  private selection: SelectionKeeper | null = null;
  private turn: ActiveTurn | null = null;
  private startingTurn = false;
  private authLinkSeen = false;
  private closing: Promise<void> | null = null;

  constructor(private readonly init: AcpSessionInit) {
    this.events = this.queue;
    this.capabilities = init.flavor.capabilities();
    this.log = init.deps.logger;
    this.desk = new ApprovalDesk({
      emit: (event) => this.emit(event),
      newId: init.deps.newId,
      clock: init.deps.clock,
    });
    const inbound = new InboundRouter({
      log: this.log,
      desk: this.desk,
      flavor: init.flavor,
      sessionId: () => this.sessionId,
      turn: () => this.turn,
      onSignInLink: () => {
        this.authLinkSeen = true;
      },
    });
    this.peer = new JsonRpcPeer({
      process: init.proc,
      dialect: { jsonrpcField: true },
      requestTimeoutMs: init.timeouts.requestMs,
      onRequest: inbound.onRequest,
      onNotification: inbound.onNotification,
      onProtocolError: inbound.onProtocolError,
    });
  }

  /** Runs the handshake. On any failure the process is gone and the error says why. */
  async start(options: OpenSessionOptions, mapping: ModeMapping): Promise<void> {
    this.peer.start();
    void this.peer.closed.then(() => this.handleProcessClosed());
    this.emit({ type: "session.updated", status: "starting" });
    const { timeouts, flavor, profile } = this.init;
    try {
      const result = await performHandshake({
        request: (method, params, timeoutMs) => this.peer.request(method, params, { timeoutMs }),
        flavor,
        options,
        mapping,
        profileId: profile.id,
        startupMs: timeouts.startupMs,
        requestMs: timeouts.requestMs,
        log: this.log,
      });
      this.agent = result.agent;
      this.sessionId = result.sessionId;
      this.selection = result.selection;
      this.capabilities = result.capabilities;
    } catch (error) {
      const failure = await explainStartupFailure(error, {
        proc: this.init.proc,
        authLinkSeen: this.authLinkSeen,
      });
      await this.abort();
      throw failure;
    }
    this.phase = "ready";
    this.emit(readyEvent(this.requireStarted()));
  }

  /** Kills the process after a failed or aborted start; the events end without a terminal. */
  async abort(): Promise<void> {
    this.phase = "closed";
    await this.terminateProcess();
    this.queue.end();
  }

  nativeSessionId(): string | null {
    return this.sessionId;
  }

  async startTurn(input: TurnInput): Promise<void> {
    this.assertReady();
    if (this.turn !== null || this.startingTurn) {
      throw new ConflictError("a turn is already running");
    }
    const { sessionId, agent, selection } = this.requireStarted();
    this.startingTurn = true;
    let prompt: unknown[];
    try {
      await selection.apply((m, p) => this.request(m, p), sessionId, this.log);
      prompt = await buildPromptBlocks(input, agent);
    } finally {
      this.startingTurn = false;
    }
    this.assertReady();
    const turn = this.beginTurn();
    this.peer.request("session/prompt", { sessionId, prompt }, { timeoutMs: NEVER_MS }).then(
      (result) => this.handlePromptResult(turn, result),
      (error: unknown) => this.handlePromptError(turn, error),
    );
  }

  steer(): Promise<void> {
    return Promise.reject(new UnsupportedError("steer", this.init.profile.id));
  }

  interrupt(): Promise<void> {
    const turn = this.turn;
    if (turn === null || turn.interrupted) return Promise.resolve();
    turn.interrupted = true;
    turn.ledger.markInterrupted();
    this.sendCancel();
    this.desk.cancelAll();
    const stuck = (): void => this.handleCancelStuck(turn);
    turn.cancelTimer = setTimeout(stuck, this.init.timeouts.cancelGraceMs);
    turn.cancelTimer.unref();
    return Promise.resolve();
  }

  respond(requestId: string, decision: RequestDecision): Promise<void> {
    try {
      this.desk.answer(requestId, decision);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return Promise.resolve();
  }

  async setModel(model: ModelSelection): Promise<void> {
    if (!this.capabilities.supportsModelSwitch) {
      throw new UnsupportedError("setModel", this.init.profile.id);
    }
    this.assertReady();
    this.requireStarted().selection.selectModel(model);
    await this.syncSelection();
  }

  async setMode(mode: PermissionMode): Promise<void> {
    if (!this.capabilities.supportsModeSwitch) {
      throw new UnsupportedError("setMode", this.init.profile.id);
    }
    this.assertReady();
    const { selection } = this.requireStarted();
    const mapping = this.init.flavor.mapMode(mode);
    if (mapping === null || !this.capabilities.permissionModes.includes(mode)) {
      throw new ValidationError(`mode "${mode}" is not supported by this provider profile`);
    }
    if (mapping.level !== selection.level) {
      throw new ValidationError(`mode "${mode}" needs another permission profile; reopen it`);
    }
    selection.selectMode(mapping);
    await this.syncSelection();
  }

  close(): Promise<void> {
    this.closing ??= this.runClose();
    return this.closing;
  }

  private async runClose(): Promise<void> {
    this.phase = "closing";
    const turn = this.turn;
    if (turn !== null) {
      this.sendCancel();
      const outcome: TurnOutcome = { status: "interrupted" };
      this.finishTurn(turn, { outcome, settle: SETTLE_INTERRUPTED, reusable: false });
    }
    await this.endSession(true);
  }

  private async endSession(announce: boolean): Promise<void> {
    await this.terminateProcess();
    if (announce) this.emit({ type: "session.updated", status: "stopped" });
    this.phase = "closed";
    this.queue.end();
  }

  private async terminateProcess(): Promise<void> {
    try {
      await this.init.proc.terminate(this.init.timeouts.closeGraceMs);
    } catch (error) {
      this.log.warn("the agent process did not stop cleanly", { error });
    }
  }

  private beginTurn(): ActiveTurn {
    const { flavor, deps, timeouts } = this.init;
    const turn: ActiveTurn = createActiveTurn({
      emitItem: (item) => this.emit({ type: "item.updated", item }),
      newId: deps.newId,
      normalizeToolCall: (record) => flavor.normalizeToolCall(record),
      usageEndsReply: flavor.repliesEndWithUsageUpdate,
      onIgnored: (kind) => this.log.debug("ignoring a session update", { kind }),
      idleMs: timeouts.idleMs,
      commandMs: timeouts.commandMs,
      isWaitingOnUser: () => this.desk.isWaiting,
      onHung: () => this.handleHung(turn),
    });
    this.turn = turn;
    this.emit({ type: "turn.started" });
    this.emit({ type: "session.updated", status: "running" });
    turn.guard.start();
    return turn;
  }

  private handlePromptResult(turn: ActiveTurn, result: unknown): void {
    if (this.turn !== turn) return;
    const parsed = PromptResultSchema.safeParse(result);
    if (!parsed.success) {
      const message = "the agent answered session/prompt with an unreadable result";
      this.finishTurn(turn, failed({ class: "provider_error", message, retryable: false }));
      return;
    }
    const { flavor, deps } = this.init;
    const reply = flavor.classifyReply({
      text: turn.ledger.replyText(),
      stopReason: parsed.data.stopReason,
      toolCallCount: turn.ledger.toolCallCount(),
      model: this.selection?.config.model?.current ?? null,
      now: deps.clock(),
    });
    const plan = planFinish(parsed.data, { interrupted: turn.interrupted, reply });
    this.finishTurn(turn, {
      ...plan,
      reusable: true,
      tokens: tokensFromResult(parsed.data, turn.ledger.usage),
    });
  }

  private handlePromptError(turn: ActiveTurn, error: unknown): void {
    if (error instanceof ProviderError && error.failure.class === "transport_error") {
      this.handleProcessClosed();
      return;
    }
    this.finishTurn(turn, failed(failureForPromptError(error)));
  }

  private handleHung(turn: ActiveTurn): void {
    if (this.turn !== turn) return;
    this.sendCancel();
    const seconds = Math.round(this.init.timeouts.idleMs / 1000);
    this.failSession("the agent stopped answering", `no update for ${seconds} s`, "failed");
  }

  private handleCancelStuck(turn: ActiveTurn): void {
    if (this.turn !== turn) return;
    this.failSession(
      "the agent did not answer session/cancel",
      "interrupt timed out",
      "interrupted",
    );
  }

  private handleProcessClosed(): void {
    if (this.phase !== "ready") return;
    void this.init.proc.exited.then(
      (exit) => {
        const how =
          exit.code === null ? `signal ${exit.signal ?? "unknown"}` : `exit code ${exit.code}`;
        this.failSession("the agent process exited unexpectedly", how, "failed");
      },
      () => this.failSession("the agent process failed", "no exit status", "failed"),
    );
  }

  /** The session cannot continue: report it, settle the turn, stop the process, end the events. */
  private failSession(summary: string, detail: string, status: "failed" | "interrupted"): void {
    if (this.phase !== "ready") return;
    this.phase = "closing";
    const tail = redactedTail(this.init.proc.stderrTail(), STDERR_TAIL_CHARS);
    const message = failureText(`${summary} (${detail})${tail === "" ? "" : `: ${tail}`}`);
    this.emit({ type: "session.updated", status: "error", detail: message });
    const turn = this.turn;
    if (turn !== null) {
      const failure: Failure = { class: "transport_error", message, retryable: true };
      const interrupted = status === "interrupted";
      this.finishTurn(turn, {
        outcome: interrupted ? { status: "interrupted" } : { status: "failed", failure },
        settle: interrupted ? SETTLE_INTERRUPTED : SETTLE_FAILED,
        reusable: false,
      });
    }
    this.closing ??= this.endSession(false);
  }

  private finishTurn(turn: ActiveTurn, finish: TurnFinish): void {
    if (this.turn !== turn) return;
    turn.guard.stop();
    if (turn.cancelTimer !== null) clearTimeout(turn.cancelTimer);
    this.desk.cancelAll();
    turn.ledger.settle(finish.settle);
    this.turn = null;
    const { profile, deps } = this.init;
    for (const event of finishEvents(finish, { profileId: profile.id, readAt: deps.clock() })) {
      this.emit(event);
    }
    if (finish.reusable && this.phase === "ready") {
      this.emit({ type: "session.updated", status: "ready" });
    }
  }

  /** Sends the stored selection now, unless a turn is starting that will send it anyway. */
  private async syncSelection(): Promise<void> {
    if (this.turn !== null || this.startingTurn) return;
    const { sessionId, selection } = this.requireStarted();
    await selection.apply((m, p) => this.request(m, p), sessionId, this.log);
  }

  private request(method: string, params: unknown): Promise<unknown> {
    return this.peer.request(method, params, { timeoutMs: this.init.timeouts.requestMs });
  }

  private sendCancel(): void {
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    try {
      this.peer.notify("session/cancel", { sessionId });
    } catch (error) {
      this.log.warn("could not send session/cancel", { error });
    }
  }

  private emit(event: AdapterEvent): void {
    this.queue.push(event);
  }

  private assertReady(): void {
    if (this.phase !== "ready") throw new ConflictError("the session is not ready for requests");
  }

  private requireStarted(): { sessionId: string; agent: AgentFacts; selection: SelectionKeeper } {
    if (this.sessionId === null || this.agent === null || this.selection === null) {
      throw new ConflictError("the session has not finished starting");
    }
    return { sessionId: this.sessionId, agent: this.agent, selection: this.selection };
  }
}

function failed(failure: Failure): TurnFinish {
  return {
    outcome: { status: "failed", failure },
    settle: SETTLE_FAILED,
    reusable: true,
  };
}
