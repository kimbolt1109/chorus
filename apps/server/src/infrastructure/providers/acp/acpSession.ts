import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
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
  sendRequest,
} from "@/infrastructure/providers/acp/acpHandshake.js";
import { InboundRouter } from "@/infrastructure/providers/acp/acpInbound.js";
import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import { buildPromptBlocks } from "@/infrastructure/providers/acp/acpPrompt.js";
import type { SelectionKeeper } from "@/infrastructure/providers/acp/acpSelection.js";
import type { AcpTimeouts } from "@/infrastructure/providers/acp/acpTimeouts.js";
import { TurnRunner } from "@/infrastructure/providers/acp/acpTurnRunner.js";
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
  private readonly turns: TurnRunner;
  private readonly log: AdapterDeps["logger"];
  private phase: Phase = "starting";
  private sessionId: string | null = null;
  private cwd: string | undefined;
  private agent: AgentFacts | null = null;
  private selection: SelectionKeeper | null = null;
  private startingTurn = false;
  private interruptRequested = false;
  private authLinkSeen = false;
  private readOnly = false;
  private sessionGrantsOnly = false;
  private transportClosed = false;
  private closing: Promise<void> | null = null;

  constructor(private readonly init: AcpSessionInit) {
    this.events = this.queue;
    this.capabilities = init.flavor.capabilities();
    this.log = init.deps.logger;
    this.desk = new ApprovalDesk({
      emit: (event) => this.emit(event),
      newId: init.deps.newId,
      clock: init.deps.clock,
      cwd: () => this.cwd,
    });
    this.turns = new TurnRunner({
      profileId: init.profile.id,
      deps: init.deps,
      flavor: init.flavor,
      timeouts: init.timeouts,
      desk: this.desk,
      emit: (event) => this.emit(event),
      sendCancel: () => this.sendCancel(),
      currentModel: () => this.selection?.config.model?.current ?? null,
      cwd: () => this.cwd,
      isReady: () => this.phase === "ready",
      onTransportLost: () => this.handleProcessClosed(),
      onSessionFailed: (summary, detail, status) => this.failSession(summary, detail, status),
    });
    const inbound = new InboundRouter({
      log: this.log,
      desk: this.desk,
      flavor: init.flavor,
      sessionId: () => this.sessionId,
      turn: () => this.turns.current,
      onConfigUpdate: (update) => this.selection?.observe(update),
      onSignInLink: () => {
        this.authLinkSeen = true;
      },
      readOnly: () => this.readOnly,
      sessionGrantsOnly: () => this.sessionGrantsOnly,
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
    this.readOnly = mapping.readOnly === true;
    this.cwd = options.cwd;
    this.sessionGrantsOnly = options.sessionGrantsOnly === true;
    this.peer.start();
    void this.peer.closed.then(() => {
      this.transportClosed = true;
      this.handleProcessClosed();
    });
    void this.init.proc.exited.then(
      () => {
        this.transportClosed = true;
      },
      () => {
        this.transportClosed = true;
      },
    );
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
    if (this.phase !== "starting") {
      throw new ProviderError({
        class: "transport_error",
        message: "opening the session was aborted",
        retryable: false,
      });
    }
    if (this.transportClosed) {
      await this.abort();
      const exit = await this.init.proc.exited.catch(() => null);
      const how =
        exit === null
          ? "no exit status"
          : exit.code === null
            ? `signal ${exit.signal ?? "unknown"}`
            : `exit code ${exit.code}`;
      const failure = await explainStartupFailure(
        new ProviderError({
          class: "transport_error",
          message: `the agent process exited before the session became ready (${how})`,
          retryable: true,
        }),
        { proc: this.init.proc, authLinkSeen: this.authLinkSeen },
      );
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
    if (this.turns.current !== null || this.startingTurn) {
      throw new ConflictError("a turn is already running");
    }
    const { sessionId, agent, selection } = this.requireStarted();
    this.startingTurn = true;
    this.interruptRequested = false;
    let prompt: unknown[];
    try {
      await selection.apply((m, p) => this.request(m, p), sessionId, this.log);
      prompt = await buildPromptBlocks(input, agent);
    } finally {
      this.startingTurn = false;
    }
    this.assertReady();
    const turn = this.turns.begin();
    if (this.interruptRequested) {
      this.interruptRequested = false;
      this.turns.endBeforePrompt(turn);
      return;
    }
    this.turns.follow(
      turn,
      this.peer.request("session/prompt", { sessionId, prompt }, { timeoutMs: NEVER_MS }),
    );
  }

  steer(): Promise<void> {
    return Promise.reject(new UnsupportedError("steer", this.init.profile.id));
  }

  interrupt(): Promise<void> {
    if (this.turns.current === null) {
      if (this.startingTurn) this.interruptRequested = true;
    } else {
      this.turns.interrupt();
    }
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
    this.readOnly = mapping.readOnly === true;
    await this.syncSelection();
  }

  close(): Promise<void> {
    this.closing ??= this.runClose();
    return this.closing;
  }

  private async runClose(): Promise<void> {
    this.phase = "closing";
    if (this.turns.current !== null) {
      this.sendCancel();
      this.turns.abandon({ status: "interrupted" });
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
    this.turns.abandon(
      status === "interrupted"
        ? { status }
        : { status, failure: { class: "transport_error", message, retryable: true } },
    );
    this.closing ??= this.endSession(false);
  }

  /** Sends the stored selection now, unless a turn is starting that will send it anyway. */
  private async syncSelection(): Promise<void> {
    if (this.turns.current !== null || this.startingTurn) return;
    const { sessionId, selection } = this.requireStarted();
    await selection.apply((m, p) => this.request(m, p), sessionId, this.log);
  }

  private request(method: string, params: unknown): Promise<unknown> {
    return sendRequest(
      (name, body, timeoutMs) => this.peer.request(name, body, { timeoutMs }),
      method,
      params,
      this.init.timeouts.requestMs,
    );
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
