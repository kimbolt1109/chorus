import type {
  CheckCommandRunner,
  CheckRunOptions,
  CheckRunResult,
} from "@/domain/teams/teamPorts.js";

import { spawnCli, type CliExit } from "./cliProcess.js";

export interface CheckCommandRunnerDeps {
  env: Record<string, string | undefined>;
  /** Maximum runtime before killing the process tree. Defaults to 10 minutes. */
  timeoutMs?: number;
  /** Maximum combined UTF-8 bytes kept in the output tail. Defaults to 16 KiB. */
  maxTailBytes?: number;
  /** Grace period before force-killing on abort or timeout. Defaults to 1 second. */
  terminateGraceMs?: number;
  /** Override platform for testing shell selection; defaults to process.platform. */
  platform?: NodeJS.Platform;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_TAIL_BYTES = 16 * 1024;
const DEFAULT_TERMINATE_GRACE_MS = 1000;

export class ShellCheckCommandRunner implements CheckCommandRunner {
  private readonly env: Record<string, string | undefined>;
  private readonly timeoutMs: number;
  private readonly maxTailBytes: number;
  private readonly terminateGraceMs: number;
  private readonly platform: NodeJS.Platform;

  constructor(deps: CheckCommandRunnerDeps) {
    this.env = deps.env;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTailBytes = deps.maxTailBytes ?? DEFAULT_MAX_TAIL_BYTES;
    this.terminateGraceMs = deps.terminateGraceMs ?? DEFAULT_TERMINATE_GRACE_MS;
    this.platform = deps.platform ?? process.platform;
  }

  async run(
    cwd: string,
    command: string,
    optionsOrSignal?: AbortSignal | CheckRunOptions,
  ): Promise<CheckRunResult> {
    const options: CheckRunOptions =
      optionsOrSignal === undefined
        ? {}
        : optionsOrSignal instanceof AbortSignal
          ? { signal: optionsOrSignal }
          : optionsOrSignal;
    const signal = options.signal;
    const effectiveTimeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (signal?.aborted === true) {
      return { command, passed: false, exitCode: null, tail: "[check command aborted]" };
    }

    const effectiveEnv = options.env === undefined ? this.env : { ...this.env, ...options.env };
    const shell = resolveShell(this.platform, effectiveEnv, command);
    const proc = spawnCli({
      command: shell.command,
      args: shell.args,
      cwd,
      env: effectiveEnv,
      stderrTailBytes: this.maxTailBytes,
      windowsVerbatimArguments: shell.windowsVerbatimArguments,
    });
    proc.closeStdin();

    let timedOut = false;
    let aborted = false;
    let terminating: Promise<CliExit | null> | null = null;

    const kill = (): void => {
      if (terminating !== null) return;
      terminating = proc.terminate(this.terminateGraceMs).catch(() => null);
    };

    const onAbort = (): void => {
      aborted = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, effectiveTimeoutMs);
    timer.unref();

    let stdoutTail: Buffer = Buffer.alloc(0);
    let readError: string | null = null;
    try {
      for await (const line of proc.lines) {
        stdoutTail = appendBounded(stdoutTail, Buffer.from(`${line}\n`, "utf8"), this.maxTailBytes);
      }
    } catch (error) {
      readError = describeError(error);
    }

    let exit: CliExit | null = null;
    try {
      exit = await proc.exited;
    } catch (error) {
      readError = readError ?? describeError(error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (terminating !== null) await terminating;
    }

    const tail = formatTail({
      stdout: decodeUtf8Tail(stdoutTail),
      stderr: proc.stderrTail(),
      maxBytes: this.maxTailBytes,
      readError,
      timedOut,
      timeoutMs: effectiveTimeoutMs,
      aborted,
    });

    const exitCode = timedOut || aborted || exit === null ? null : exit.code;
    const passed = !timedOut && !aborted && readError === null && exitCode === 0;
    return { command, passed, exitCode, tail, timedOut };
  }
}

export function createCheckCommandRunner(deps: CheckCommandRunnerDeps): CheckCommandRunner {
  return new ShellCheckCommandRunner(deps);
}

function resolveShell(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  command: string,
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === "win32") {
    const comspec = findEnvCaseInsensitive(env, "comspec") ?? "cmd.exe";
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${command}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: "/bin/sh", args: ["-c", command] };
}

function findEnvCaseInsensitive(
  env: Record<string, string | undefined>,
  target: string,
): string | undefined {
  const lower = target.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value !== undefined && value.trim() !== "") {
      return value;
    }
  }
  return undefined;
}

function appendBounded(existing: Buffer, chunk: Buffer, limit: number): Buffer {
  if (chunk.length >= limit) return chunk.subarray(chunk.length - limit);
  const combined = Buffer.concat([existing, chunk]);
  return combined.length > limit ? combined.subarray(combined.length - limit) : combined;
}

function decodeUtf8Tail(buf: Buffer): string {
  let start = 0;
  while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString("utf8");
}

function formatTail(input: {
  stdout: string;
  stderr: string;
  maxBytes: number;
  readError: string | null;
  timedOut: boolean;
  timeoutMs: number;
  aborted: boolean;
}): string {
  const parts: string[] = [];
  if (input.stdout.trim() !== "") parts.push(input.stdout.trimEnd());
  if (input.stderr.trim() !== "") parts.push(input.stderr.trimEnd());
  if (input.readError !== null) parts.push(`[check command error: ${input.readError}]`);
  if (input.timedOut) parts.push(`[check command timed out after ${input.timeoutMs}ms]`);
  if (input.aborted) parts.push("[check command aborted]");
  const joined = parts.join("\n");
  const buf = Buffer.from(joined, "utf8");
  if (buf.length <= input.maxBytes) return joined;
  return decodeUtf8Tail(buf.subarray(buf.length - input.maxBytes));
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
