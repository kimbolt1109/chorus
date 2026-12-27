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
  type ProviderSession,
  type RequestDecision,
  type SessionStatus,
  type TurnInput,
} from "@chorus/core";

import type { CliProcess } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { compactionNotice } from "@/infrastructure/providers/compactionNotice.js";
import { LifeSigns } from "@/infrastructure/providers/lifeSigns.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import { ClaudeConnection, readInitialization } from "./claudeConnection.js";
import { writeDiff } from "./claudeEdits.js";
import { claudeFailure, redactDiagnostic, resultFailure } from "./claudeFailure.js";
import { ClaudeItems } from "./claudeItems.js";
import { CLAUDE_CAPABILITIES, permissionMode } from "./claudeLaunch.js";
import { ClaudeRequests, ownTools } from "./claudeRequests.js";
import { ClaudeTurns, countBackgroundAgents, type ClaudeTerminal } from "./claudeTurns.js";
import { liveQuota, usageTime } from "./claudeUsage.js";
import { wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

export interface ClaudeSessionTimeouts {
  interruptRequestTimeoutMs?: number;
  interruptResultTimeoutMs?: number;
}

export class ClaudeSession implements ProviderSession {
  readonly capabilities = CLAUDE_CAPABILITIES;
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly events: AsyncIterable<AdapterEvent> = this.queue;

  private readonly connection: ClaudeConnection;
  private readonly items: ClaudeItems;
  private readonly requests: ClaudeRequests;
  private readonly turns: ClaudeTurns;
  private readonly lifeSigns: LifeSigns;
  private status: SessionStatus = "starting";
  private sessionId: string | undefined;
  private model: string;
  private version: string | undefined;
  private limitReset: string | undefined;
  private pendingCount = 0;
  private failStartup: ((failure: Failure) => void) | undefined;
  private deferredModel: ModelSelection | undefined;
  private modelChange: Promise<void> | undefined;
  private preparing = false;
  private closeTask: Promise<void> | undefined;
  private disposeTask: Promise<void> | undefined;

  constructor(
    private readonly profileId: string,
    private readonly options: OpenSessionOptions,
    private readonly deps: AdapterDeps,
    process: CliProcess,
    private readonly disposeFiles: () => Promise<void>,
    private readonly timeouts: ClaudeSessionTimeouts = {},
  ) {
    this.model = options.model.model;
    this.items = new ClaudeItems(
      (event) => this.queue.push(event),
      () => deps.newId(),
      options.cwd,
    );
    this.turns = new ClaudeTurns(
      (event) => this.queue.push(event),
      timeouts.interruptResultTimeoutMs,
    );
    this.lifeSigns = new LifeSigns((event) => this.queue.push(event), deps.clock);
    this.publish("starting");
    this.connection = new ClaudeConnection(process, deps, (frame) => this.receive(frame));
    this.requests = new ClaudeRequests(
      (frame) => this.connection.send(frame),
      (event) => this.queue.push(event),
      deps.clock,
      {
        sessionGrantsOnly: options.sessionGrantsOnly,
        allowedTools: ownTools(options.mcpServers),
        writeDiff: (path, content) => writeDiff(path, content, options.cwd),
      },
    );
    void this.connection.closed.then((failure) => this.processExited(failure));
  }

  async initialize(): Promise<void> {
    const signal = this.options.signal;
    const startup = new Promise<never>((_resolve, reject) => {
      this.failStartup = (failure) => reject(new ProviderError(failure));
    });
    const aborted = () =>
      this.failStartup?.(claudeFailure("transport_error", "Claude startup was aborted."));
    signal?.addEventListener("abort", aborted, { once: true });
    try {
      if (signal?.aborted === true)
        throw new ProviderError(claudeFailure("transport_error", "Claude startup was aborted."));
      const response = await Promise.race([
        startup,
        this.connection.request({ subtype: "initialize" }),
      ]);
      this.ensureUsable();
      if (wireObject(response) === undefined)
        throw new ProviderError(
          claudeFailure("transport_error", "Claude returned an invalid initialize response."),
        );
      const init = readInitialization(response);
      this.version = init.version;
      if (init.version !== undefined && !/^2\.1(?:\.|$)/.test(init.version)) {
        this.deps.logger.warn("Claude CLI is outside the researched 2.1 version series", {
          version: redactDiagnostic(init.version),
        });
      }
      this.sessionId = init.sessionId ?? this.sessionId;
      this.model = init.models.find(({ id }) => id === this.model)?.resolvedModel ?? this.model;
      const effective = init.permissionMode;
      const detail =
        effective === undefined || effective === permissionMode(this.options.mode)
          ? undefined
          : "Claude reported permission mode " + effective;
      this.publish("ready", detail);
    } finally {
      this.failStartup = undefined;
      signal?.removeEventListener("abort", aborted);
    }
  }

  nativeSessionId(): string | null {
    return this.sessionId ?? null;
  }

  /** The MCP servers Claude Code has, in its own words. */
  mcpStatus(): Promise<unknown> {
    return this.connection.request({ subtype: "mcp_status" });
  }

  async startTurn(input: TurnInput): Promise<void> {
    this.ensureUsable();
    if (this.turns.running || this.preparing)
      throw new ConflictError("A Claude turn is already running");
    if (input.attachments.length > 0) throw new UnsupportedError("Attachments", this.profileId);
    this.preparing = true;
    try {
      const model = this.deferredModel;
      this.deferredModel = undefined;
      if (model !== undefined) await this.switchModel(model);
      else await this.modelChange;
      this.ensureUsable();
      if (this.turns.running) throw new ConflictError("Claude started a background turn");
      // A rejected write must not register a turn or emit a turn event.
      this.connection.send({
        type: "user",
        message: { role: "user", content: input.text },
        parent_tool_use_id: null,
      });
      this.beginTurn();
    } finally {
      this.preparing = false;
    }
  }

  async steer(): Promise<void> {
    throw new UnsupportedError("Steering", this.profileId);
  }

  interrupt({ turnOnly = false } = {}): Promise<void> {
    const request = () =>
      this.connection.request({ subtype: "interrupt" }, this.timeouts.interruptRequestTimeoutMs);
    const giveUp = () => {
      void this.close().catch(() => {
        this.deps.logger.warn("Claude CLI could not be stopped after the interrupt failed");
      });
    };
    if (!turnOnly && !this.turns.running && this.pendingCount > 0)
      return this.stopAgents(request, giveUp);
    return this.turns.interrupt(request, () => this.requests.cancelAll(), giveUp);
  }

  /** Outside a turn the same request ends the background agents; no result follows it. */
  private async stopAgents(request: () => Promise<unknown>, giveUp: () => void): Promise<void> {
    try {
      await request();
    } catch (error) {
      giveUp();
      throw error;
    }
    if (!this.turns.running) this.requests.cancelAll();
  }

  async respond(requestId: string, decision: RequestDecision): Promise<void> {
    if (this.turns.interrupting) {
      throw new ValidationError("The Claude request is no longer answerable");
    }
    const declinedTool = this.requests.respond(requestId, decision);
    if (declinedTool !== undefined) this.items.decline(declinedTool);
  }

  async setModel(model: ModelSelection): Promise<void> {
    this.ensureUsable();
    if (this.turns.running || this.preparing) {
      this.deferredModel = model;
      return;
    }
    this.deferredModel = undefined;
    await this.switchModel(model);
  }

  async setMode(mode: PermissionMode): Promise<void> {
    this.ensureUsable();
    if (mode === "full" && this.options.mode !== "full") {
      throw new ConflictError("full access needs a session started in full access; reopen it");
    }
    if (!this.capabilities.permissionModes.includes(mode))
      throw new UnsupportedError("Permission mode", this.profileId);
    const response = wireObject(
      await this.connection.request({ subtype: "set_permission_mode", mode: permissionMode(mode) }),
    );
    if (response?.mode !== permissionMode(mode)) {
      throw new ProviderError(
        claudeFailure("permission_error", "Claude did not confirm the requested permission mode."),
      );
    }
  }

  close(): Promise<void> {
    this.closeTask ??= this.stop();
    return this.closeTask;
  }

  private async stop(): Promise<void> {
    const wasActive = this.turns.running || this.pendingCount > 0 || this.status === "starting";
    if (!this.queue.ended) {
      this.publish("stopped");
      this.finishTurn({ type: "turn.terminal", status: "interrupted", sessionReusable: false });
      this.clearBackground();
      this.queue.end();
    }
    try {
      await this.connection.terminate(wasActive ? 0 : undefined);
    } catch {
      throw new ProviderError(claudeFailure("transport_error", "Claude CLI could not be stopped."));
    } finally {
      await this.dispose();
    }
  }

  private dispose(): Promise<void> {
    this.disposeTask ??= this.disposeFiles().catch(() => {
      this.deps.logger.warn("Could not remove Claude launch configuration");
    });
    return this.disposeTask;
  }

  private ensureUsable(): void {
    if (this.status === "stopped" || this.status === "error")
      throw new ConflictError("The Claude session is closed");
  }

  private switchModel(model: ModelSelection): Promise<void> {
    const change = (this.modelChange ?? Promise.resolve()).then(async () => {
      this.ensureUsable();
      const reply = wireObject(
        await this.connection.request({ subtype: "set_model", model: model.model }),
      );
      this.model = wireString(reply?.model) ?? model.model;
      if (model.effort !== undefined) {
        await this.connection.request({
          subtype: "apply_flag_settings",
          settings: { effortLevel: model.effort },
        });
      }
    });
    this.modelChange = change.catch(() => {});
    return change;
  }

  private publish(status: SessionStatus, detail?: string): void {
    this.status = status;
    this.queue.push({
      type: "session.updated",
      status,
      detail,
      nativeSessionId: this.nativeSessionId() ?? undefined,
      model: this.model,
      cliVersion: this.version,
    });
  }

  private beginTurn(nativeTurnId?: string, unprompted?: boolean): void {
    this.turns.start(nativeTurnId, unprompted);
    this.publish("running");
  }

  private finishTurn(terminal: ClaudeTerminal): void {
    if (terminal.sessionReusable && this.pendingCount > 0) this.requests.cancelAllButAgents();
    else this.requests.cancelAll();
    this.items.finish(terminal.status, terminal.sessionReusable);
    this.turns.finish(terminal);
  }

  private processExited(failure: Failure): void {
    if (!this.queue.ended) {
      if (this.status !== "error") this.publish("error", failure.message);
      this.finishTurn({ type: "turn.terminal", status: "failed", sessionReusable: false, failure });
      this.clearBackground();
      this.queue.end();
    }
    void this.dispose();
  }

  private clearBackground(): void {
    if (this.pendingCount === 0) return;
    this.pendingCount = 0;
    this.queue.push({ type: "background.updated", pendingCount: 0 });
  }

  private receive(frame: WireObject): void {
    if (this.queue.ended) return;
    const id = wireString(frame.session_id);
    const actualModel =
      frame.type === "system" && frame.subtype === "init" ? wireString(frame.model) : undefined;
    if (
      (id !== undefined && id !== this.sessionId) ||
      (actualModel !== undefined && actualModel !== this.model)
    ) {
      this.sessionId = id ?? this.sessionId;
      this.model = actualModel ?? this.model;
      this.publish(this.status);
    }
    if (!this.dispatch(frame))
      this.deps.logger.debug("Skipping unrecognized or malformed Claude frame");
  }

  private dispatch(frame: WireObject): boolean {
    switch (frame.type) {
      case "system":
        return this.system(frame);
      case "stream_event":
        if (isHiddenThinking(frame)) this.lifeSigns.note();
        return this.items.stream(frame);
      case "assistant":
        this.turns.observeAssistant(frame);
        return this.items.assistant(frame);
      case "user":
        return this.items.toolResults(frame, this.turns.interrupting);
      case "result":
        return this.result(frame);
      case "rate_limit_event": {
        const rate = wireObject(frame.rate_limit_info);
        this.limitReset =
          rate?.status === "rejected" && rate.isUsingOverage !== true
            ? usageTime(rate.resetsAt)
            : undefined;
        const usage = liveQuota(this.profileId, this.deps.clock(), rate);
        if (usage !== null) this.queue.push({ type: "quota.updated", usage });
        return rate !== undefined;
      }
      case "control_request":
        return this.requests.open(frame, this.turns.running || this.pendingCount > 0);
      case "control_cancel_request": {
        const id = wireString(frame.request_id);
        if (id !== undefined) this.requests.cancel(id);
        return id !== undefined;
      }
      default:
        return false;
    }
  }

  private system(frame: WireObject): boolean {
    switch (frame.subtype) {
      case "init":
        // Claude can wake up on a background notification and initialize a turn with no user input.
        if (!this.turns.running && this.status === "ready") {
          this.beginTurn(wireString(frame.uuid), true);
        }
        return true;
      case "status":
        return true;
      case "thinking_tokens":
      case "api_retry":
        this.lifeSigns.note();
        return true;
      case "compact_boundary":
        this.queue.push({
          type: "item.updated",
          item: compactionNotice(
            wireString(frame.uuid) ?? this.deps.newId(),
            wireString(frame.parent_tool_use_id),
          ),
        });
        return true;
      case "permission_denied":
        this.items.decline(frame.tool_use_id);
        return true;
      case "background_tasks_changed": {
        if (!Array.isArray(frame.tasks)) return false;
        this.pendingCount = frame.tasks.length;
        if (this.pendingCount === 0 && !this.turns.running) this.requests.cancelAll();
        const agents = countBackgroundAgents(frame.tasks);
        this.queue.push({
          type: "background.updated",
          pendingCount: this.pendingCount,
          ...(agents === this.pendingCount ? {} : { agentCount: agents }),
        });
        return true;
      }
      case "task_started":
      case "task_progress":
      case "task_updated":
      case "task_notification":
        return this.items.task(frame);
      default:
        return false;
    }
  }

  private result(frame: WireObject): boolean {
    if (wireString(frame.subtype) === undefined) return false;
    const failure = resultFailure(frame, this.limitReset);
    if (!this.turns.running) {
      if (failure !== undefined) this.failStartup?.(failure);
      return true;
    }
    const terminal = this.turns.result(frame, this.model, failure);
    if (terminal === undefined) return true;
    if (terminal.tokens !== undefined)
      this.queue.push({ type: "tokens.updated", tokens: terminal.tokens });
    for (const denied of wireObjects(frame.permission_denials))
      this.items.decline(denied.tool_use_id);
    this.finishTurn(terminal);
    this.publish(
      terminal.sessionReusable ? "ready" : "error",
      terminal.sessionReusable ? undefined : terminal.failure?.message,
    );
    return true;
  }
}

/** Claude Code streams the thinking of most models without its text. */
function isHiddenThinking(frame: WireObject): boolean {
  const delta = wireObject(wireObject(frame.event)?.delta);
  return delta?.type === "thinking_delta" && delta.thinking === "";
}
