import { existsSync, mkdirSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

import {
  ConflictError,
  ProviderError,
  UnsupportedError,
  ValidationError,
  type AdapterEvent,
  type Failure,
  type ModelSelection,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type ProviderSession,
  type ProviderStatus,
  type SessionStatus,
  type TurnInput,
  type UsageSnapshot,
} from "@chorus/core";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { runCli } from "@/infrastructure/providers/acp/cliCommand.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { quotedLength } from "@/lib/commandLine.js";

import { findHermes, HermesPrograms, type HermesProgram } from "./hermesLauncher.js";

const DEFAULT_PROBE_MS = 20_000;
const STDERR_TAIL_MAX = 1_500;
/**
 * A message travels on the command line, which Windows ends at 32,767 characters. The rest is for
 * the program's path, its start code and the model.
 */
const TURN_TEXT_LIMIT = 30_000;
const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/;

export const HERMES_CAPABILITIES: ProviderCapabilities = {
  // `hermes -z` runs every command without asking, whatever Hermes's own settings say.
  permissionModes: ["full"],
  supportsInterrupt: true,
  supportsResume: false,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: false,
  supportsApprovals: false,
  supportsQuestions: false,
  supportsSystemPromptAppend: false,
  supportsMcpInjection: false,
  supportsImages: false,
  forgetsBetweenTurns: true,
  turnTextLimit: TURN_TEXT_LIMIT,
  streamsCommandOutput: false,
  hasBackgroundWork: false,
  reportsQuota: false,
};

export interface HermesAdapterOptions {
  probeTimeoutMs?: number;
}

interface ActiveTurn {
  proc: CliProcess;
  itemId: string;
  text: string;
  emitted: boolean;
  interrupted: boolean;
  settled: boolean;
  done: Promise<void>;
}

/** Builds CLI arguments for a single Hermes turn: `hermes -z <prompt> -m <model>`. */
export function buildHermesArgs(prompt: string, model: string): string[] {
  return ["-z", prompt, "-m", model];
}

/** ProviderAdapter implementation for Hermes CLI (`hermes --version`, `hermes -z <prompt> -m <model>`). */
export function createHermesAdapter(
  profile: ProviderProfile,
  deps: AdapterDeps,
  options: HermesAdapterOptions = {},
): ProviderAdapter {
  if (profile.kind !== "hermes") {
    throw new ValidationError(`profile "${profile.id}" is kind "${profile.kind}", not "hermes"`);
  }
  const probeMs = options.probeTimeoutMs ?? DEFAULT_PROBE_MS;
  const programs = new HermesPrograms(deps, probeMs);

  async function probe(): Promise<ProviderStatus> {
    const status: ProviderStatus = {
      profileId: profile.id,
      installed: false,
      version: null,
      signedIn: "unknown",
      binaryPath: null,
      models: [],
      warnings: [],
      checkedAt: deps.clock(),
    };
    const binary = findHermes(profile, deps);
    const program = binary === null || !existsSync(binary) ? null : await programs.resolve(binary);
    if (program === null) {
      status.warnings.push(`Could not find the ${profile.label} executable.`);
      return status;
    }
    status.installed = true;
    status.binaryPath = binary;

    const cwd = deps.dataDir === "" ? "." : deps.dataDir;
    if (deps.dataDir !== "") mkdirSync(deps.dataDir, { recursive: true });
    const run = await runCli(
      deps,
      {
        command: program.command,
        args: [...program.args, "--version"],
        cwd,
        env: deps.env,
        stderrTailBytes: 8192,
      },
      probeMs,
    );
    if (run.timedOut) {
      status.warnings.push(`hermes --version did not finish within ${probeMs} ms`);
      return status;
    }
    const firstLine = run.lines.find((line) => line.trim() !== "")?.trim();
    if (run.exit?.code !== 0 || firstLine === undefined) {
      const detail = failureText(run.stderr.trim(), 300);
      status.warnings.push(`hermes --version failed (exit ${run.exit?.code}): ${detail}`);
      return status;
    }
    status.version = VERSION_PATTERN.exec(firstLine)?.[0] ?? firstLine;
    return status;
  }

  function readQuota(): Promise<UsageSnapshot | null> {
    return Promise.resolve(null);
  }

  async function open(openOptions: OpenSessionOptions): Promise<ProviderSession> {
    if (!HERMES_CAPABILITIES.permissionModes.includes(openOptions.mode)) {
      throw new ValidationError(
        "Hermes runs every command without asking. Type /full to give this thread Full access, or choose another model.",
      );
    }
    const binary = findHermes(profile, deps);
    const program = binary === null ? null : await programs.resolve(binary);
    if (openOptions.signal?.aborted === true) {
      throw new ProviderError({
        class: "transport_error",
        message: "Hermes startup was aborted.",
        retryable: false,
      });
    }
    if (program === null) {
      throw new ProviderError({
        class: "transport_error",
        message: `Could not find the ${profile.label} executable.`,
        retryable: false,
      });
    }
    return new HermesSession(profile.id, program, openOptions, deps);
  }

  return {
    profile,
    capabilities: () => HERMES_CAPABILITIES,
    probe,
    readQuota,
    open,
  };
}

class HermesSession implements ProviderSession {
  readonly capabilities = HERMES_CAPABILITIES;
  private readonly queue = new AsyncQueue<AdapterEvent>();
  readonly events: AsyncIterable<AdapterEvent> = this.queue;

  private status: SessionStatus = "starting";
  private model: string;
  private activeTurn: ActiveTurn | null = null;
  private closing = false;
  private closeTask: Promise<void> | undefined;

  constructor(
    private readonly profileId: string,
    private readonly program: HermesProgram,
    private readonly options: OpenSessionOptions,
    private readonly deps: AdapterDeps,
  ) {
    this.model = options.model.model;
    this.publish("starting");
    this.publish("ready");
  }

  nativeSessionId(): string | null {
    return null;
  }

  async startTurn(input: TurnInput): Promise<void> {
    this.ensureUsable();
    if (this.activeTurn !== null) {
      throw new ConflictError("A Hermes turn is already running");
    }
    if (input.attachments.length > 0) {
      throw new UnsupportedError("Attachments", this.profileId);
    }
    if (quotedLength(input.text) > TURN_TEXT_LIMIT) {
      throw new ValidationError(
        "This message is too long for Hermes, which takes about 30,000 characters. Put the text in a file and name the file.",
      );
    }

    const proc = this.deps.spawn({
      command: this.program.command,
      args: [...this.program.args, ...buildHermesArgs(input.text, this.model)],
      cwd: this.options.cwd,
      env: this.deps.env,
    });
    proc.closeStdin();

    if (proc.pid === -1) {
      await proc.exited;
      throw new ProviderError({
        class: "transport_error",
        message: "Could not start Hermes CLI.",
        retryable: false,
      });
    }

    const turn: ActiveTurn = {
      proc,
      itemId: this.deps.newId(),
      text: "",
      emitted: false,
      interrupted: false,
      settled: false,
      done: Promise.resolve(),
    };
    this.activeTurn = turn;
    this.queue.push({ type: "turn.started" });
    this.publish("running");
    turn.done = this.runTurn(turn);
  }

  async steer(): Promise<void> {
    throw new UnsupportedError("Steering", this.profileId);
  }

  async interrupt(): Promise<void> {
    const turn = this.activeTurn;
    if (turn === null || turn.settled) return;
    turn.interrupted = true;
    await turn.proc.terminate(0).catch(() => undefined);
    await turn.done;
  }

  async respond(): Promise<void> {
    throw new UnsupportedError("Requests", this.profileId);
  }

  async setModel(model: ModelSelection): Promise<void> {
    this.ensureUsable();
    this.model = model.model;
  }

  async setMode(): Promise<void> {
    throw new UnsupportedError("Mode switching", this.profileId);
  }

  close(): Promise<void> {
    this.closeTask ??= this.stop();
    return this.closeTask;
  }

  private async stop(): Promise<void> {
    this.closing = true;
    const turn = this.activeTurn;
    if (turn !== null && !turn.settled) {
      turn.interrupted = true;
      await turn.proc.terminate(0).catch(() => undefined);
      this.settleTurn(turn, "interrupted", false);
      await turn.done;
    }
    if (!this.queue.ended) {
      this.publish("stopped");
      this.queue.end();
    }
  }

  private async runTurn(turn: ActiveTurn): Promise<void> {
    let readError: string | null = null;
    try {
      for await (const rawLine of turn.proc.lines) {
        if (this.closing || turn.interrupted || this.queue.ended) break;
        const clean = stripVTControlCharacters(rawLine);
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

    const tail = redactedTail(turn.proc.stderrTail(), STDERR_TAIL_MAX);
    const reason =
      readError ??
      (exit?.code !== null && exit?.code !== undefined
        ? `Hermes CLI exited with code ${exit.code}`
        : `Hermes CLI terminated (${exit?.signal ?? "unknown"})`);
    const message = failureText(tail === "" ? reason : `${reason}: ${tail}`);
    const failure: Failure = { class: "transport_error", message, retryable: true };
    this.publish("error", failure.message);
    this.settleTurn(turn, "failed", false, failure);
    this.queue.end();
  }

  private settleTurn(
    turn: ActiveTurn,
    status: "completed" | "interrupted" | "failed",
    sessionReusable: boolean,
    failure?: Failure,
  ): void {
    if (turn.settled) return;
    turn.settled = true;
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

  private ensureUsable(): void {
    if (this.closing || this.status === "stopped" || this.status === "error" || this.queue.ended) {
      throw new ConflictError("The Hermes session is closed");
    }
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
