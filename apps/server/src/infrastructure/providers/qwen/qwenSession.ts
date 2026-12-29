import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type Failure,
  type OpenSessionOptions,
  type ProviderCapabilities,
  type ProviderSession,
  type SessionStatus,
  type TokenUsage,
  type TurnInput,
} from "@chorus/core";

import { LOST_SESSION_CODE, lostSessionFailure } from "@/domain/providers/lostSession.js";
import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  parseWireLine,
  wireString,
  type WireObject,
} from "@/infrastructure/providers/claude/claudeWire.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import { qwenResultFailure, QwenStreamTracker, readQwenUsage } from "./qwenStreamFrames.js";

export const QWEN_CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["plan", "ask", "auto"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: false,
  supportsModeSwitch: false,
  supportsApprovals: false,
  supportsQuestions: false,
  supportsSystemPromptAppend: false,
  supportsMcpInjection: false,
  supportsImages: false,
  readsProjectEnvFile: true,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: false,
};

export interface QwenTimeouts {
  probeMs?: number;
  interruptMs?: number;
}

const DEFAULT_INTERRUPT_MS = 5_000;
const STDERR_TAIL_MAX = 1_500;
const LEAVE_MS = 1_000;
const RESUME_REFUSED = /Error resuming session/i;
/** Qwen's code for input it cannot use, which a session ID it does not know is. */
const BAD_INPUT_EXIT = 42;

export class QwenSession implements ProviderSession {
  readonly capabilities = QWEN_CAPABILITIES;
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly events: AsyncIterable<AdapterEvent> = this.queue;

  private readonly tracker: QwenStreamTracker;
  private status: SessionStatus = "starting";
  private sessionId: string | null = null;
  private model: string;
  private cliVersion: string | undefined;
  private turnRunning = false;
  private interrupting = false;
  private interruptTimer: NodeJS.Timeout | undefined;
  private closeTask: Promise<void> | undefined;
  private reading: Promise<void> = Promise.resolve();
  /** Why no turn can start here: Qwen left without ever having had the session to resume. */
  private lost: Failure | undefined;
  private finishedTurns = 0;

  constructor(
    private readonly profileId: string,
    private readonly options: OpenSessionOptions,
    private readonly deps: AdapterDeps,
    private readonly proc: CliProcess,
    private readonly timeouts: QwenTimeouts = {},
  ) {
    this.model = options.model.model;
    this.sessionId = options.resume?.nativeSessionId ?? null;
    this.tracker = new QwenStreamTracker(
      (event) => this.queue.push(event),
      () => this.deps.newId(),
      options.cwd,
    );
  }

  async initialize(): Promise<void> {
    this.publish("starting");
    if (this.options.signal?.aborted === true) {
      await this.abort();
      throw transportError("Qwen startup was aborted.");
    }
    if (this.proc.pid === -1) {
      try {
        await this.proc.exited;
      } catch (error) {
        await this.abort();
        if (error instanceof ProviderError) throw error;
        throw transportError("Could not start Qwen Code CLI.");
      }
      await this.abort();
      throw transportError("Could not start Qwen Code CLI.");
    }
    this.publish("ready");
    this.reading = this.readLoop();
  }

  async abort(): Promise<void> {
    this.clearInterruptTimer();
    this.status = "stopped";
    this.queue.end();
    await this.proc.terminate(0).catch(() => undefined);
  }

  nativeSessionId(): string | null {
    return this.sessionId;
  }

  async startTurn(input: TurnInput): Promise<void> {
    this.ensureUsable();
    if (this.turnRunning) {
      throw new ConflictError("A Qwen turn is already running");
    }
    if (input.attachments.length > 0) {
      throw new UnsupportedError("Attachments", this.profileId);
    }
    try {
      this.proc.write(
        JSON.stringify({
          type: "user",
          message: { role: "user", content: input.text },
        }),
      );
    } catch (error) {
      if (this.options.resume !== undefined) {
        // The program has left; what it said on the way out is read before this is reported.
        await this.proc.terminate(LEAVE_MS).catch(() => undefined);
        await this.reading;
        if (this.lost !== undefined) throw new ProviderError(this.lost, { cause: error });
      }
      throw new ProviderError(
        {
          class: "transport_error",
          message: "Could not write prompt to Qwen Code CLI.",
          retryable: true,
        },
        { cause: error },
      );
    }
    this.turnRunning = true;
    this.interrupting = false;
    this.queue.push({ type: "turn.started" });
    this.publish("running");
  }

  async steer(): Promise<void> {
    throw new UnsupportedError("Steering", this.profileId);
  }

  async interrupt(): Promise<void> {
    if (!this.turnRunning || this.interrupting || this.queue.ended) return;
    this.interrupting = true;
    try {
      this.proc.write(
        JSON.stringify({
          type: "control_request",
          request_id: this.deps.newId(),
          request: { subtype: "interrupt" },
        }),
      );
    } catch {
      this.deps.logger.debug("Could not write interrupt control request to Qwen CLI");
    }
    const timeoutMs = this.timeouts.interruptMs ?? DEFAULT_INTERRUPT_MS;
    this.interruptTimer = setTimeout(() => {
      if (!this.turnRunning || this.queue.ended) return;
      this.settleTurn("interrupted", false);
      this.publish("stopped", "Qwen interrupt timed out");
      this.queue.end();
      void this.proc.terminate(0).catch(() => undefined);
    }, timeoutMs);
    this.interruptTimer.unref();
  }

  async respond(): Promise<void> {
    throw new UnsupportedError("Requests", this.profileId);
  }

  async setModel(): Promise<void> {
    throw new UnsupportedError("Model switching", this.profileId);
  }

  async setMode(): Promise<void> {
    throw new UnsupportedError("Mode switching", this.profileId);
  }

  close(): Promise<void> {
    this.closeTask ??= this.stop();
    return this.closeTask;
  }

  private async stop(): Promise<void> {
    this.clearInterruptTimer();
    const wasRunning = this.turnRunning;
    if (!this.queue.ended) {
      if (wasRunning) {
        this.settleTurn("interrupted", false);
      }
      this.publish("stopped");
      this.queue.end();
    }
    await this.proc.terminate(wasRunning ? 0 : undefined).catch(() => undefined);
  }

  private ensureUsable(): void {
    if (this.lost !== undefined) throw new ProviderError(this.lost);
    if (this.status === "stopped" || this.status === "error" || this.queue.ended) {
      throw new ConflictError("The Qwen session is closed");
    }
  }

  private async readLoop(): Promise<void> {
    let reason = "Qwen Code CLI exited unexpectedly";
    try {
      for await (const line of this.proc.lines) {
        if (this.queue.ended) break;
        if (line.trim() === "") continue;
        const frame = parseWireLine(line);
        if (frame === undefined || wireString(frame.type) === undefined) {
          this.deps.logger.debug("Skipping non-JSON or untyped Qwen stdout line");
          continue;
        }
        this.handleFrame(frame);
      }
    } catch {
      reason = "Could not read Qwen Code CLI output";
    }

    if (this.queue.ended) return;

    let exit: CliExit | undefined;
    try {
      exit = await this.proc.exited;
      if (exit.code !== null) reason += ` (code ${exit.code})`;
      else if (exit.signal !== null) reason += ` (${exit.signal})`;
    } catch {
      reason += " while stopping";
    }

    const tail = redactedTail(this.proc.stderrTail(), STDERR_TAIL_MAX);
    const message = failureText(tail === "" ? reason : `${reason}: ${tail}`);
    const failure: Failure = this.neverHadSession(exit, tail)
      ? lostSessionFailure(message)
      : { class: "transport_error", message, retryable: true };
    this.clearInterruptTimer();
    if (failure.code === LOST_SESSION_CODE && !this.turnRunning) {
      // The next message is told why, so that it can start over; the stream stays open until then.
      this.lost = failure;
      return;
    }
    this.publish("error", failure.message);
    if (this.turnRunning) {
      this.settleTurn("failed", false, failure);
    }
    this.queue.end();
  }

  private neverHadSession(exit: CliExit | undefined, stderr: string): boolean {
    if (this.options.resume === undefined || this.finishedTurns > 0) return false;
    return RESUME_REFUSED.test(stderr) || (exit?.code === BAD_INPUT_EXIT && stderr === "");
  }

  private handleFrame(frame: WireObject): void {
    const id = wireString(frame.session_id);
    if (id !== undefined && id !== this.sessionId) {
      this.sessionId = id;
      this.publish(this.status);
    }

    switch (frame.type) {
      case "system":
        this.handleSystem(frame);
        break;
      case "stream_event":
        this.tracker.handleStreamEvent(frame);
        break;
      case "assistant":
        this.tracker.handleAssistant(frame);
        break;
      case "user":
        this.tracker.handleToolResults(frame, this.interrupting);
        break;
      case "tool_use":
        this.tracker.openToolBlock(frame);
        break;
      case "tool_result":
        this.tracker.applyToolResult(frame, this.interrupting);
        break;
      case "result":
        this.handleResult(frame);
        break;
      case "control_response":
        break;
      default:
        this.deps.logger.debug("Ignoring unrecognized Qwen frame", { type: frame.type });
        break;
    }
  }

  private handleSystem(frame: WireObject): void {
    if (frame.subtype !== "init") return;
    const reportedModel = wireString(frame.model);
    const reportedVersion = wireString(frame.version ?? frame.qwen_code_version);
    const changed =
      (reportedModel !== undefined && reportedModel !== this.model) ||
      (reportedVersion !== undefined && reportedVersion !== this.cliVersion);
    if (reportedModel !== undefined) this.model = reportedModel;
    if (reportedVersion !== undefined) this.cliVersion = reportedVersion;
    if (changed) this.publish(this.status);
  }

  private handleResult(frame: WireObject): void {
    if (!this.turnRunning) return;
    this.clearInterruptTimer();
    const tokens = readQwenUsage(frame.usage);
    if (tokens !== undefined) {
      this.queue.push({ type: "tokens.updated", tokens });
    }
    this.finishedTurns += 1;
    const failure = qwenResultFailure(frame);
    const terminalStatus = this.interrupting
      ? "interrupted"
      : failure === undefined
        ? "completed"
        : "failed";
    const reusable = this.interrupting ? true : failure?.class !== "auth";
    this.settleTurn(terminalStatus, reusable, this.interrupting ? undefined : failure, tokens);
    this.publish(reusable ? "ready" : "error", reusable ? undefined : failure?.message);
  }

  private settleTurn(
    status: "completed" | "interrupted" | "failed",
    sessionReusable: boolean,
    failure?: Failure,
    tokens?: TokenUsage,
  ): void {
    if (!this.turnRunning) return;
    this.tracker.settleAll(status);
    this.turnRunning = false;
    this.interrupting = false;
    this.queue.push({
      type: "turn.terminal",
      status,
      ...(failure === undefined ? {} : { failure }),
      ...(tokens === undefined ? {} : { tokens }),
      sessionReusable,
    });
  }

  private publish(status: SessionStatus, detail?: string): void {
    this.status = status;
    this.queue.push({
      type: "session.updated",
      status,
      ...(detail === undefined ? {} : { detail }),
      ...(this.sessionId === null ? {} : { nativeSessionId: this.sessionId }),
      model: this.model,
      ...(this.cliVersion === undefined ? {} : { cliVersion: this.cliVersion }),
    });
  }

  private clearInterruptTimer(): void {
    if (this.interruptTimer === undefined) return;
    clearTimeout(this.interruptTimer);
    this.interruptTimer = undefined;
  }
}

function transportError(message: string): ProviderError {
  return new ProviderError({ class: "transport_error", message, retryable: false });
}
