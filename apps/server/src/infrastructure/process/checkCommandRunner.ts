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
  /** Maximum UTF-8 bytes kept for comparing one run with another. Defaults to 512 KiB. */
  maxOutputBytes?: number;
  /** Grace period before force-killing on abort or timeout. Defaults to 1 second. */
  terminateGraceMs?: number;
  /** Override platform for testing shell selection; defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** native/uriel-launcher: with it, a command that fails or is stopped leaves nothing running. */
  launcherPath?: string | null;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_TAIL_BYTES = 16 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024;
const DEFAULT_TERMINATE_GRACE_MS = 1000;

export class ShellCheckCommandRunner implements CheckCommandRunner {
  private readonly env: Record<string, string | undefined>;
  private readonly timeoutMs: number;
  private readonly maxTailBytes: number;
  private readonly maxOutputBytes: number;
  private readonly terminateGraceMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly launcherPath: string | null;

  constructor(deps: CheckCommandRunnerDeps) {
    this.env = deps.env;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTailBytes = deps.maxTailBytes ?? DEFAULT_MAX_TAIL_BYTES;
    this.maxOutputBytes = Math.max(
      deps.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      this.maxTailBytes,
    );
    this.terminateGraceMs = deps.terminateGraceMs ?? DEFAULT_TERMINATE_GRACE_MS;
    this.platform = deps.platform ?? process.platform;
    this.launcherPath = deps.launcherPath ?? null;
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
    const startedAt = performance.now();
    const shell = resolveShell(this.platform, effectiveEnv, command);
    const proc = spawnCli(
      {
        command: shell.command,
        args: shell.args,
        cwd,
        env: effectiveEnv,
        // One character more than is kept, so that a cut can be told from output that just fits.
        stderrTailBytes: this.maxOutputBytes + 4,
        windowsVerbatimArguments: shell.windowsVerbatimArguments,
      },
      this.launcherPath,
    );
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

    const stdout = new ByteTail(this.maxOutputBytes);
    let readError: string | null = null;
    try {
      for await (const line of proc.lines) stdout.add(`${line}\n`);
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

    const stderr = proc.stderrTail();
    const { joined, stderrLength } = joinOutput({
      stdout: stdout.text(),
      stderr,
      readError,
      timedOut,
      timeoutMs: effectiveTimeoutMs,
      aborted,
    });
    const output = lastBytes(joined, this.maxOutputBytes);
    const tail = lastBytes(joined, this.maxTailBytes);
    // `output` is the end of `joined`, so it is counted from there.
    const stderrStart = stderrLength === null ? 0 : output.length - stderrLength;
    const truncated =
      stdout.cut || output !== joined || Buffer.byteLength(stderr, "utf8") > this.maxOutputBytes;

    const exitCode = timedOut || aborted || exit === null ? null : exit.code;
    const passed = !timedOut && !aborted && readError === null && exitCode === 0;
    return {
      command,
      passed,
      exitCode,
      tail,
      output,
      ...(stderrStart > 0 ? { stderrStart } : {}),
      truncated,
      durationMs: Math.round(performance.now() - startedAt),
      timedOut,
      ...(readError === null ? {} : { error: readError }),
    };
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

/** The last `limit` bytes of everything added. */
class ByteTail {
  private chunks: Buffer[] = [];
  /** Chunks before this one are no longer wanted; they are removed together, not one per line. */
  private first = 0;
  private bytes = 0;
  /** True once something had to be dropped. */
  cut = false;

  constructor(private readonly limit: number) {}

  add(text: string): void {
    const chunk = Buffer.from(text, "utf8");
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    if (this.bytes <= this.limit) return;
    this.cut = true;
    let oldest = this.chunks[this.first];
    while (oldest !== undefined && this.bytes - oldest.length >= this.limit) {
      this.bytes -= oldest.length;
      this.first += 1;
      oldest = this.chunks[this.first];
    }
    if (this.first <= this.chunks.length / 2) return;
    this.chunks = this.chunks.slice(this.first);
    this.first = 0;
  }

  text(): string {
    const all = Buffer.concat(this.chunks.slice(this.first));
    return decodeUtf8Tail(all.subarray(Math.max(0, all.length - this.limit)));
  }
}

function decodeUtf8Tail(buf: Buffer): string {
  let start = 0;
  while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString("utf8");
}

function lastBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  return buf.length <= maxBytes ? text : decodeUtf8Tail(buf.subarray(buf.length - maxBytes));
}

function joinOutput(input: {
  stdout: string;
  stderr: string;
  readError: string | null;
  timedOut: boolean;
  timeoutMs: number;
  aborted: boolean;
}): {
  joined: string;
  /** Length of stderr and the notes after it; null unless both streams said something. */
  stderrLength: number | null;
} {
  const stdout = input.stdout.trimEnd();
  const stderr = input.stderr.trimEnd();
  const parts = [stderr].filter((text) => text !== "");
  if (input.readError !== null) parts.push(`[check command error: ${input.readError}]`);
  if (input.timedOut) parts.push(`[check command timed out after ${input.timeoutMs}ms]`);
  if (input.aborted) parts.push("[check command aborted]");
  const rest = parts.join("\n");
  return {
    joined: [stdout, rest].filter((text) => text !== "").join("\n"),
    stderrLength: stdout === "" || stderr === "" ? null : rest.length,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
