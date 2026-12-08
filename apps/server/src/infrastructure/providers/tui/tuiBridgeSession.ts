import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type ProviderCapabilities,
  type ProviderSession,
  type SessionStatus,
  type TurnInput,
} from "@chorus/core";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";

import {
  buildTuiArgs,
  cleanTuiOutput,
  processFailure,
  transportError,
  type TuiSessionConfig,
} from "./tuiBridgeConfig.js";

interface ActiveTurn {
  proc: CliProcess;
  itemId: string;
  text: string;
  emitted: boolean;
  interrupted: boolean;
  settled: boolean;
  done: Promise<void>;
}

const DEFAULT_IDLE_SETTLE_MS = 150;

export class TuiBridgeSession implements ProviderSession {
  readonly capabilities: ProviderCapabilities;
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly events: AsyncIterable<AdapterEvent> = this.queue;

  private status: SessionStatus = "starting";
  private model: string;
  private persistentProc: CliProcess | null = null;
  private activeTurn: ActiveTurn | null = null;
  private idleTimer: NodeJS.Timeout | undefined;
  private closing = false;
  private closeTask: Promise<void> | undefined;

  constructor(private readonly config: TuiSessionConfig) {
    this.capabilities = config.capabilities;
    this.model = config.options.model.model;
  }

  async initialize(): Promise<void> {
    this.publish("starting");
    if (this.config.options.signal?.aborted === true) {
      await this.abort();
      throw transportError("TUI bridge startup was aborted.");
    }
    if (this.config.delivery === "stdin") {
      const args = buildTuiArgs(
        this.config.baseArgs,
        this.model,
        undefined,
        this.config.bridgeOptions,
        "stdin",
      );
      const proc = this.config.deps.spawn({
        command: this.config.command,
        args,
        cwd: this.config.options.cwd,
        env: this.config.deps.env,
      });
      if (proc.pid === -1) {
        try {
          await proc.exited;
        } catch (error) {
          await this.abort();
          if (error instanceof ProviderError) throw error;
          throw transportError("Could not start TUI bridge process.");
        }
        await this.abort();
        throw transportError("Could not start TUI bridge process.");
      }
      this.persistentProc = proc;
      void this.readPersistentLoop(proc);
    }
    this.publish("ready");
  }

  async abort(): Promise<void> {
    this.clearIdleTimer();
    this.closing = true;
    this.status = "stopped";
    this.queue.end();
    const proc = this.persistentProc ?? this.activeTurn?.proc ?? null;
    if (proc !== null) {
      await proc.terminate(0).catch(() => undefined);
    }
  }

  nativeSessionId(): string | null {
    return null;
  }

  async startTurn(input: TurnInput): Promise<void> {
    this.ensureUsable();
    if (this.activeTurn !== null) {
      throw new ConflictError("A TUI bridge turn is already running");
    }
    if (input.attachments.length > 0) {
      throw new UnsupportedError("Attachments", this.config.profileId);
    }
    if (this.config.delivery === "stdin") {
      this.startStdinTurn(input.text);
      return;
    }
    await this.startArgTurn(input.text);
  }

  async steer(): Promise<void> {
    throw new UnsupportedError("Steering", this.config.profileId);
  }

  async interrupt(): Promise<void> {
    const turn = this.activeTurn;
    if (turn === null || turn.settled) return;
    this.clearIdleTimer();
    turn.interrupted = true;
    if (this.config.delivery === "stdin") {
      this.settleTurn(turn, "interrupted", false);
      this.publish("stopped");
      this.queue.end();
      await turn.proc.terminate(0).catch(() => undefined);
      return;
    }
    await turn.proc.terminate(0).catch(() => undefined);
    await turn.done;
  }

  async respond(): Promise<void> {
    throw new UnsupportedError("Requests", this.config.profileId);
  }

  async setModel(model: ModelSelection): Promise<void> {
    if (!this.capabilities.supportsModelSwitch) {
      throw new UnsupportedError("Model switching", this.config.profileId);
    }
    this.ensureUsable();
    this.model = model.model;
  }

  async setMode(): Promise<void> {
    throw new UnsupportedError("Mode switching", this.config.profileId);
  }

  close(): Promise<void> {
    this.closeTask ??= this.stop();
    return this.closeTask;
  }

  private startStdinTurn(text: string): void {
    const proc = this.persistentProc;
    if (proc === null) {
      throw new ConflictError("The TUI bridge process is not running");
    }
    try {
      proc.write(text);
    } catch (error) {
      throw new ProviderError(
        {
          class: "transport_error",
          message: "Could not write prompt to TUI bridge stdin.",
          retryable: true,
        },
        { cause: error },
      );
    }
    this.beginTurn(proc);
  }

  private async startArgTurn(text: string): Promise<void> {
    const args = buildTuiArgs(
      this.config.baseArgs,
      this.model,
      text,
      this.config.bridgeOptions,
      "arg",
    );
    const proc = this.config.deps.spawn({
      command: this.config.command,
      args,
      cwd: this.config.options.cwd,
      env: this.config.deps.env,
    });
    proc.closeStdin();
    if (proc.pid === -1) {
      await proc.exited;
      throw transportError("Could not start TUI bridge process.");
    }
    const turn = this.beginTurn(proc);
    turn.done = this.readArgTurn(turn);
  }

  private beginTurn(proc: CliProcess): ActiveTurn {
    const turn: ActiveTurn = {
      proc,
      itemId: this.config.deps.newId(),
      text: "",
      emitted: false,
      interrupted: false,
      settled: false,
      done: Promise.resolve(),
    };
    this.activeTurn = turn;
    this.queue.push({ type: "turn.started" });
    this.publish("running");
    return turn;
  }

  private async readArgTurn(turn: ActiveTurn): Promise<void> {
    let readError: string | null = null;
    try {
      for await (const rawLine of turn.proc.lines) {
        if (this.closing || turn.interrupted || this.queue.ended) break;
        const clean = cleanTuiOutput(rawLine);
        this.appendTurnText(turn, clean);
      }
    } catch (error) {
      readError = error instanceof Error ? error.message : String(error);
    }

    let exit: CliExit | null = null;
    try {
      exit = await turn.proc.exited;
    } catch (error) {
      readError ??= error instanceof Error ? error.message : String(error);
    }

    if (turn.settled || this.queue.ended) return;

    if (this.closing || turn.interrupted) {
      this.settleTurn(turn, "interrupted", !this.closing);
      if (!this.closing) this.publish("ready");
      return;
    }
    if (readError === null && exit?.code === 0) {
      this.settleTurn(turn, "completed", true);
      this.publish("ready");
      return;
    }
    const failure = processFailure(turn.proc, readError, exit);
    this.publish("error", failure.message);
    this.settleTurn(turn, "failed", false, failure);
    this.queue.end();
  }

  private async readPersistentLoop(proc: CliProcess): Promise<void> {
    let readError: string | null = null;
    try {
      for await (const rawLine of proc.lines) {
        if (this.closing || this.queue.ended) break;
        const clean = cleanTuiOutput(rawLine);
        const turn = this.activeTurn;
        if (turn === null || turn.settled) continue;

        const marker = this.config.bridgeOptions.turnEndMarker;
        if (marker !== undefined && clean.trim() === marker) {
          this.clearIdleTimer();
          this.settleTurn(turn, "completed", true);
          this.publish("ready");
          continue;
        }
        this.appendTurnText(turn, clean);
        if (marker === undefined) {
          this.armIdleSettle(turn);
        }
      }
    } catch (error) {
      readError = error instanceof Error ? error.message : String(error);
    }

    this.clearIdleTimer();
    let exit: CliExit | null = null;
    try {
      exit = await proc.exited;
    } catch (error) {
      readError ??= error instanceof Error ? error.message : String(error);
    }

    if (this.closing || this.queue.ended) return;

    const turn = this.activeTurn;
    if (readError === null && exit?.code === 0) {
      if (turn !== null && !turn.settled) {
        this.settleTurn(turn, "completed", false);
      }
      this.publish("stopped");
      this.queue.end();
      return;
    }

    const failure = processFailure(proc, readError, exit);
    this.publish("error", failure.message);
    if (turn !== null && !turn.settled) {
      this.settleTurn(turn, "failed", false, failure);
    }
    this.queue.end();
  }

  private armIdleSettle(turn: ActiveTurn): void {
    this.clearIdleTimer();
    const delayMs = this.config.bridgeOptions.idleSettleMs ?? DEFAULT_IDLE_SETTLE_MS;
    this.idleTimer = setTimeout(() => {
      if (this.activeTurn !== turn || turn.settled || this.closing || this.queue.ended) return;
      this.settleTurn(turn, "completed", true);
      this.publish("ready");
    }, delayMs);
    this.idleTimer.unref();
  }

  private appendTurnText(turn: ActiveTurn, clean: string): void {
    turn.text = turn.emitted ? `${turn.text}\n${clean}` : clean;
    turn.emitted = true;
    this.queue.push({
      type: "item.updated",
      item: {
        id: turn.itemId,
        type: "assistant_message",
        status: "running",
        text: turn.text,
        streaming: true,
      },
    });
  }

  private settleTurn(
    turn: ActiveTurn,
    status: "completed" | "interrupted" | "failed",
    sessionReusable: boolean,
    failure?: Failure,
  ): void {
    if (turn.settled) return;
    turn.settled = true;
    this.clearIdleTimer();
    if (this.activeTurn === turn) {
      this.activeTurn = null;
    }
    if (turn.emitted && !this.queue.ended) {
      this.queue.push({
        type: "item.updated",
        item: {
          id: turn.itemId,
          type: "assistant_message",
          status,
          text: turn.text,
          streaming: false,
        },
      });
    }
    if (!this.queue.ended) {
      this.queue.push({
        type: "turn.terminal",
        status,
        ...(failure === undefined ? {} : { failure }),
        sessionReusable,
      });
    }
  }

  private async stop(): Promise<void> {
    this.closing = true;
    this.clearIdleTimer();
    const turn = this.activeTurn;
    const proc = this.persistentProc ?? turn?.proc ?? null;
    if (turn !== null && !turn.settled) {
      turn.interrupted = true;
      this.settleTurn(turn, "interrupted", false);
    }
    if (!this.queue.ended) {
      this.publish("stopped");
      this.queue.end();
    }
    if (proc !== null) {
      await proc.terminate(turn !== null ? 0 : undefined).catch(() => undefined);
    }
    if (turn !== null) {
      await turn.done;
    }
  }

  private ensureUsable(): void {
    if (this.closing || this.status === "stopped" || this.status === "error" || this.queue.ended) {
      throw new ConflictError("The TUI bridge session is closed");
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private publish(status: SessionStatus, detail?: string): void {
    this.status = status;
    this.queue.push({
      type: "session.updated",
      status,
      ...(detail === undefined ? {} : { detail }),
      model: this.model,
    });
  }
}
