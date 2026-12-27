import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
} from "node:child_process";
import { Writable, type Readable } from "node:stream";

import { ProviderError } from "@chorus/core";

import { AsyncQueue } from "@/lib/asyncQueue.js";
import { getLogger } from "@/lib/logger.js";

import { launcherStart, launcherStartError, LauncherLink } from "./jobLauncher.js";
import { windowsProgram } from "./windowsPrograms.js";

export interface SpawnCliOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  /** Called for every variable in `env`; return true to keep it out of the child. */
  removeEnv?: (key: string) => boolean;
  stderrTailBytes?: number;
  /** Passed to child_process.spawn on win32 so cmd.exe /d /s /c keeps quotes intact. */
  windowsVerbatimArguments?: boolean;
}

export interface CliExit {
  code: number | null;
  signal: string | null;
}

export interface CliProcess {
  /**
   * -1 when the process could not be started. Through the launcher this is the launcher's id, and
   * it turns to -1 when the launcher finds that the file cannot be run.
   */
  readonly pid: number;
  /** Stdout split on LF with a trailing CR removed; ends at EOF. Single consumer. */
  readonly lines: AsyncIterable<string>;
  write(line: string): void;
  closeStdin(): void;
  stderrTail(): string;
  /** Rejects with a transport_error ProviderError when the process could not be started. */
  readonly exited: Promise<CliExit>;
  terminate(graceMs?: number): Promise<CliExit>;
}

type PipedChild = ChildProcessByStdio<Writable, Readable, Readable>;

const DEFAULT_STDERR_TAIL_BYTES = 65536;
const DEFAULT_TERMINATE_GRACE_MS = 4000;
const PIPE_DRAIN_GRACE_MS = 1000;
const KILL_WAIT_MS = 5000;
const TASKKILL_NOT_FOUND = 128;

const log = getLogger("cliProcess");

/**
 * Starts a CLI. With `launcherPath` (native/uriel-launcher, Windows only) everything the CLI
 * started ends with it when it crashes, is killed, or this server dies. What it left running stays
 * when it ends with code 0, or when it was given input and ends because that input was closed. A
 * missing launcher means a direct start.
 */
export function spawnCli(options: SpawnCliOptions, launcherPath: string | null = null): CliProcess {
  return startThroughLauncher(options, launcherPath) ?? startDirectly(options);
}

function startThroughLauncher(
  options: SpawnCliOptions,
  launcherPath: string | null,
): CliProcess | null {
  try {
    const start = launcherStart(options, launcherPath);
    if (start === null) return null;
    const child = spawn(start.file, start.args, {
      ...spawnOptions(options),
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      argv0: start.argv0,
    });
    const link = child.stdio[3];
    if (child.pid !== undefined && hasPipes(child) && link instanceof Writable) {
      return new SpawnedCliProcess(child, options, new LauncherLink(link));
    }
    child.once("error", (error) => log.warn("could not start the launcher", { error }));
  } catch (error) {
    log.warn("could not start the launcher", { error });
  }
  return null;
}

function startDirectly(options: SpawnCliOptions): CliProcess {
  let child: ChildProcess;
  try {
    child = spawn(options.command, options.args, spawnOptions(options));
  } catch (error) {
    return new UnstartedCliProcess(
      options.command,
      Promise.resolve(startFailure(options.command, error)),
    );
  }
  if (!hasPipes(child)) {
    return new UnstartedCliProcess(options.command, awaitStartFailure(child, options.command));
  }
  return new SpawnedCliProcess(child, options, null);
}

function spawnOptions(options: SpawnCliOptions): SpawnOptions {
  return {
    cwd: options.cwd,
    env: buildEnv(options.env, options.removeEnv),
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: options.windowsVerbatimArguments,
    detached: process.platform !== "win32",
  };
}

/** Kills `pid` and everything it started: taskkill /T /F on Windows, the process group elsewhere. */
export async function killTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    await taskkill(pid);
    return;
  }
  signalIgnoringMissing(-pid);
  signalIgnoringMissing(pid);
}

function buildEnv(
  env: Record<string, string | undefined>,
  removeEnv: ((key: string) => boolean) | undefined,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (removeEnv?.(key) === true) continue;
    result[key] = value;
  }
  return result;
}

/** Node returns a child without stdio streams when the OS is out of file descriptors. */
function hasPipes(child: ChildProcess): child is PipedChild {
  return child.stdin !== null && child.stdout !== null && child.stderr !== null;
}

function awaitStartFailure(child: ChildProcess, command: string): Promise<ProviderError> {
  return new Promise<ProviderError>((resolve) => {
    child.once("error", (error) => resolve(startFailure(command, error)));
  });
}

function startFailure(command: string, error: unknown): ProviderError {
  let reason = String(error);
  if (error instanceof Error) {
    reason = "code" in error && typeof error.code === "string" ? error.code : error.message;
  }
  return new ProviderError(
    {
      class: "transport_error",
      message: `could not start ${command}: ${reason}`,
      retryable: false,
    },
    { cause: error },
  );
}

function stdinClosedError(command: string): ProviderError {
  return new ProviderError({
    class: "transport_error",
    message: `cannot write to ${command}: stdin is closed`,
    retryable: false,
  });
}

function isMissingProcess(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function signalIgnoringMissing(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch (error) {
    if (!isMissingProcess(error)) throw error;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isMissingProcess(error);
  }
}

function taskkill(pid: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(windowsProgram("taskkill"), ["/pid", String(pid), "/T", "/F"], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      reject(
        new ProviderError(
          {
            class: "transport_error",
            message: `could not run taskkill for pid ${pid}: ${error.message}`,
            retryable: false,
          },
          { cause: error },
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0 || code === TASKKILL_NOT_FOUND || !isAlive(pid)) {
        resolve();
        return;
      }
      reject(
        new ProviderError({
          class: "transport_error",
          message: `taskkill could not end pid ${pid} (exit ${code}): ${stderr.trim()}`,
          retryable: false,
        }),
      );
    });
  });
}

/** Stand-in returned when the OS refused to create the process at all. */
class UnstartedCliProcess implements CliProcess {
  readonly pid = -1;
  readonly lines: AsyncIterable<string>;
  readonly exited: Promise<CliExit>;
  private readonly command: string;

  constructor(command: string, failure: Promise<ProviderError>) {
    const queue = new AsyncQueue<string>();
    queue.end();
    this.lines = queue;
    this.command = command;
    this.exited = failure.then((error): never => {
      throw error;
    });
    this.exited.catch(() => undefined);
  }

  write(): void {
    throw stdinClosedError(this.command);
  }

  closeStdin(): void {}

  stderrTail(): string {
    return "";
  }

  terminate(): Promise<CliExit> {
    return Promise.resolve({ code: null, signal: null });
  }
}

class SpawnedCliProcess implements CliProcess {
  pid: number;
  readonly lines: AsyncIterable<string>;
  readonly exited: Promise<CliExit>;

  private readonly queue = new AsyncQueue<string>();
  private readonly command: string;
  private readonly stderrLimit: number;
  private stderr: Buffer = Buffer.alloc(0);
  /** The unfinished line, joined only once its end arrives. */
  private pendingLine: string[] = [];
  private stdinClosed = false;
  private gotInput = false;
  private drainTimer: NodeJS.Timeout | null = null;
  private resolveExit!: (exit: CliExit) => void;
  private rejectExit!: (error: Error) => void;

  constructor(
    private readonly child: PipedChild,
    options: SpawnCliOptions,
    private readonly launcher: LauncherLink | null,
  ) {
    this.pid = child.pid ?? -1;
    this.command = options.command;
    this.stderrLimit = options.stderrTailBytes ?? DEFAULT_STDERR_TAIL_BYTES;
    this.lines = this.queue;
    this.exited = new Promise<CliExit>((resolve, reject) => {
      this.resolveExit = resolve;
      this.rejectExit = reject;
    });
    this.exited.catch(() => undefined);
    this.attach();
  }

  write(line: string): void {
    if (this.stdinClosed || !this.child.stdin.writable) throw stdinClosedError(this.command);
    this.gotInput = true;
    this.child.stdin.write(`${line}\n`);
  }

  closeStdin(): void {
    if (this.stdinClosed) return;
    this.stdinClosed = true;
    // A CLI that reads its input ends at the end of it. One that has closed its output is already
    // dying, and one that never got input does not notice.
    if (this.gotInput && !this.child.stdout.readableEnded) this.launcher?.leaveTheRest();
    this.child.stdin.end();
  }

  stderrTail(): string {
    let start = 0;
    while (start < this.stderr.length && ((this.stderr[start] ?? 0) & 0xc0) === 0x80) start += 1;
    return this.stderr.subarray(start).toString("utf8");
  }

  async terminate(graceMs: number = DEFAULT_TERMINATE_GRACE_MS): Promise<CliExit> {
    if (this.pid === -1) return { code: null, signal: null };
    this.closeStdin();
    const graceful = await this.waitForExit(graceMs);
    if (graceful !== null) return graceful;
    this.launcher?.clearTheRest();
    await killTree(this.pid);
    const forced = await this.waitForExit(KILL_WAIT_MS);
    if (forced === null) {
      throw new ProviderError({
        class: "transport_error",
        message: `${this.command} (pid ${this.pid}) did not exit after it was killed`,
        retryable: false,
      });
    }
    return forced;
  }

  private attach(): void {
    const { child } = this;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.acceptStdout(chunk));
    child.stdout.on("end", () => this.finishLines());
    child.stdout.on("close", () => this.finishLines());
    child.stdout.on("error", (error) => this.failLines(error));
    child.stderr.on("data", (chunk: Buffer) => this.keepStderr(chunk));
    child.stderr.on("error", (error) => log.debug("stderr error", { error }));
    child.stdin.on("error", (error) => {
      this.stdinClosed = true;
      log.debug("stdin error", { error });
    });
    child.on("error", (error) => this.handleChildError(error));
    child.on("exit", () => this.handleExit());
    child.on("close", (code, signal) => this.handleClose(code, signal));
  }

  private acceptStdout(chunk: string): void {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end >= 0; end = chunk.indexOf("\n", start)) {
      this.pendingLine.push(chunk.slice(start, end));
      this.queue.push(withoutCarriageReturn(this.pendingLine.join("")));
      this.pendingLine = [];
      start = end + 1;
    }
    if (start < chunk.length) this.pendingLine.push(chunk.slice(start));
  }

  private finishLines(): void {
    if (this.queue.ended) return;
    const rest = this.pendingLine.join("");
    if (rest !== "") this.queue.push(withoutCarriageReturn(rest));
    this.pendingLine = [];
    this.queue.end();
  }

  private failLines(error: Error): void {
    if (this.queue.ended) return;
    this.queue.end(
      new ProviderError(
        {
          class: "transport_error",
          message: `reading stdout of ${this.command} failed: ${error.message}`,
          retryable: false,
        },
        { cause: error },
      ),
    );
  }

  private keepStderr(chunk: Buffer): void {
    const combined = Buffer.concat([this.stderr, chunk]);
    this.stderr =
      combined.length > this.stderrLimit
        ? combined.subarray(combined.length - this.stderrLimit)
        : combined;
  }

  private handleChildError(error: Error): void {
    if (this.pid !== -1) {
      log.debug("child process error", { command: this.command, error });
      return;
    }
    this.stdinClosed = true;
    this.clearDrainTimer();
    this.queue.end();
    this.rejectExit(startFailure(this.command, error));
  }

  /** Grandchildren can keep the pipes open after the root exits; give EOF a moment, then cut. */
  private handleExit(): void {
    this.stdinClosed = true;
    if (this.drainTimer !== null) return;
    const { child } = this;
    this.drainTimer = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }, PIPE_DRAIN_GRACE_MS);
    this.drainTimer.unref();
  }

  private handleClose(code: number | null, signal: NodeJS.Signals | null): void {
    this.clearDrainTimer();
    this.stdinClosed = true;
    this.finishLines();
    if (this.pid === -1) return;
    const startError = this.launcher === null ? null : launcherStartError(code);
    if (startError !== null) {
      this.pid = -1;
      this.rejectExit(startFailure(this.command, startError));
      return;
    }
    this.resolveExit({ code, signal });
  }

  private clearDrainTimer(): void {
    if (this.drainTimer === null) return;
    clearTimeout(this.drainTimer);
    this.drainTimer = null;
  }

  private async waitForExit(ms: number): Promise<CliExit | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    });
    try {
      const exited = this.exited.catch(() => ({ code: null, signal: null }));
      return await Promise.race([exited, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function withoutCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
