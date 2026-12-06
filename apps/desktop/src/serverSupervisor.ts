import { spawn, type ChildProcess } from "node:child_process";

import type { DesktopLogLevel } from "./config.js";
import {
  attachLineReader,
  checkServerHealth,
  delayMs,
  reserveLoopbackPort,
  runWindowsTaskkill,
  terminateChildProcess,
} from "./serverProcess.js";

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_STOP_GRACE_MS = 2_000;
const MAX_STDERR_CHARS = 16_384;

export interface ServerLaunchSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface StartedServer {
  readonly port: number;
  readonly origin: string;
  readonly pid: number | undefined;
}

export interface ServerSupervisor {
  start(): Promise<StartedServer>;
  stop(): Promise<void>;
  isRunning(): boolean;
  port(): number | null;
}

export interface ServerSupervisorOptions {
  serverEntry: string;
  port: number;
  sessionToken: string;
  webDir: string;
  dataDir: string;
  logLevel: DesktopLogLevel;
  env: NodeJS.ProcessEnv;
  isPackaged?: boolean;
  execPath?: string;
  nodeCommand?: string;
  platform?: NodeJS.Platform;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  stopGraceMs?: number;
  spawnProcess?: typeof spawn;
  fetchFn?: typeof fetch;
  resolveEphemeralPort?: () => Promise<number>;
  killProcessTree?: (pid: number) => Promise<void>;
  onUnexpectedExit?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
  }) => void;
}

export function parseListeningPort(line: string): number | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.msg !== undefined && record.msg !== "listening") return null;
  const port = record.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return port;
}

export function buildServerLaunchSpec(options: {
  serverEntry: string;
  port: number;
  sessionToken: string;
  webDir: string;
  dataDir: string;
  logLevel: DesktopLogLevel;
  env: NodeJS.ProcessEnv;
  isPackaged?: boolean;
  execPath?: string;
  nodeCommand?: string;
}): ServerLaunchSpec {
  const childEnv: NodeJS.ProcessEnv = {
    ...options.env,
    APP_PORT: String(options.port),
    APP_HOST: LOOPBACK_HOST,
    APP_SESSION_TOKEN: options.sessionToken,
    APP_WEB_DIR: options.webDir,
    APP_DATA_DIR: options.dataDir,
    APP_LOG_LEVEL: options.logLevel,
  };

  if (options.isPackaged === true) {
    childEnv.ELECTRON_RUN_AS_NODE = "1";
    return {
      command: options.execPath ?? process.execPath,
      args: [options.serverEntry],
      env: childEnv,
    };
  }

  delete childEnv.ELECTRON_RUN_AS_NODE;
  return {
    command: options.nodeCommand ?? "node",
    args: [options.serverEntry],
    env: childEnv,
  };
}

export function createServerSupervisor(options: ServerSupervisorOptions): ServerSupervisor {
  const spawnProcess = options.spawnProcess ?? spawn;
  const fetchFn = options.fetchFn ?? fetch;
  const platform = options.platform ?? process.platform;
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
  const resolveEphemeralPort = options.resolveEphemeralPort ?? reserveLoopbackPort;
  const killProcessTree =
    options.killProcessTree ?? ((pid: number) => runWindowsTaskkill(pid, spawnProcess));

  let child: ChildProcess | null = null;
  let activePort: number | null = null;
  let startedServer: StartedServer | null = null;
  let startPromise: Promise<StartedServer> | null = null;
  let stopPromise: Promise<void> | null = null;
  let stopping = false;
  let stderrTail = "";

  function appendStderr(chunk: string): void {
    stderrTail = `${stderrTail}${chunk}`;
    if (stderrTail.length > MAX_STDERR_CHARS) {
      stderrTail = stderrTail.slice(-MAX_STDERR_CHARS);
    }
  }

  async function launchAndWaitReady(): Promise<StartedServer> {
    const launchPort = options.port === 0 ? await resolveEphemeralPort() : options.port;
    const spec = buildServerLaunchSpec({
      serverEntry: options.serverEntry,
      port: launchPort,
      sessionToken: options.sessionToken,
      webDir: options.webDir,
      dataDir: options.dataDir,
      logLevel: options.logLevel,
      env: options.env,
      isPackaged: options.isPackaged,
      execPath: options.execPath,
      nodeCommand: options.nodeCommand,
    });

    const proc = spawnProcess(spec.command, spec.args, {
      env: spec.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    child = proc;
    activePort = launchPort > 0 ? launchPort : null;

    const status: {
      earlyExit: { code: number | null; signal: NodeJS.Signals | null } | null;
      spawnError: Error | null;
    } = { earlyExit: null, spawnError: null };

    const handleLine = (line: string): void => {
      const announced = parseListeningPort(line);
      if (announced !== null) activePort = announced;
    };

    attachLineReader(proc.stdout, handleLine);
    attachLineReader(proc.stderr, (line) => {
      appendStderr(`${line}\n`);
      handleLine(line);
    });

    proc.once("error", (error: Error) => {
      status.spawnError = error;
    });
    proc.once("exit", (code, signal) => {
      status.earlyExit = { code, signal };
      if (startedServer !== null && !stopping) {
        startedServer = null;
        options.onUnexpectedExit?.({ code, signal, stderr: stderrTail.trim() });
      }
    });

    const deadline = Date.now() + startupTimeoutMs;
    try {
      while (Date.now() < deadline) {
        if (stopping) throw new Error("Server startup aborted because supervisor was stopped");
        if (status.spawnError !== null) {
          throw new Error(`Failed to spawn Chorus server: ${status.spawnError.message}`);
        }
        if (status.earlyExit !== null) {
          throw formatCrashError(status.earlyExit.code, status.earlyExit.signal, stderrTail);
        }
        if (activePort !== null && (await checkServerHealth(activePort, fetchFn))) {
          const started: StartedServer = {
            port: activePort,
            origin: `http://${LOOPBACK_HOST}:${activePort}`,
            pid: proc.pid,
          };
          startedServer = started;
          return started;
        }
        await delayMs(pollIntervalMs);
      }
      throw formatTimeoutError(startupTimeoutMs, activePort, stderrTail);
    } catch (error) {
      await terminateChildProcess(proc, platform, stopGraceMs, killProcessTree);
      if (child === proc) {
        child = null;
        activePort = null;
        startedServer = null;
      }
      throw error;
    }
  }

  function start(): Promise<StartedServer> {
    if (startedServer !== null && isRunning()) return Promise.resolve(startedServer);
    if (startPromise !== null) return startPromise;
    stopping = false;
    stopPromise = null;
    stderrTail = "";
    startPromise = launchAndWaitReady().finally(() => {
      startPromise = null;
    });
    return startPromise;
  }

  function stop(): Promise<void> {
    if (stopPromise !== null) return stopPromise;
    stopping = true;
    const target = child;
    stopPromise = (async () => {
      if (target !== null) {
        await terminateChildProcess(target, platform, stopGraceMs, killProcessTree);
      }
      if (child === target) {
        child = null;
        activePort = null;
        startedServer = null;
      }
    })();
    return stopPromise;
  }

  function isRunning(): boolean {
    return child !== null && child.exitCode === null && child.signalCode === null;
  }

  return { start, stop, isRunning, port: () => activePort };
}

function formatCrashError(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): Error {
  const reason = signal !== null ? `signal ${signal}` : `code ${String(code)}`;
  const detail = stderr.trim();
  const suffix = detail.length > 0 ? `\n${detail}` : "";
  return new Error(`Chorus server exited before becoming healthy (${reason})${suffix}`);
}

function formatTimeoutError(timeoutMs: number, port: number | null, stderr: string): Error {
  const portLabel = port === null ? "unknown port" : `port ${port}`;
  const detail = stderr.trim();
  const suffix = detail.length > 0 ? `\n${detail}` : "";
  return new Error(
    `Chorus server did not become healthy on ${portLabel} within ${timeoutMs}ms${suffix}`,
  );
}
