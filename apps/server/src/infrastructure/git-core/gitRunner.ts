import {
  execFile,
  type ChildProcess,
  type ExecFileException,
  type ExecFileOptionsWithStringEncoding,
} from "node:child_process";
import { stat } from "node:fs/promises";

import { killTree } from "@/infrastructure/process/cliProcess.js";
import { findOnPath } from "@/infrastructure/process/findExecutable.js";

import { GitError, GitOutputTooLargeError } from "./gitError.js";

export type ToolName = "git" | "gh";
type Environment = Record<string, string | undefined>;

const MAX_BUFFER_BYTES = 64 * 1024 * 1024;
/** How long one command may run when its caller names no limit of its own. */
export const DEFAULT_TIMEOUT_MS = 120_000;
const KILL_GRACE_MS = 5_000;
const MAX_BUFFER_CODE = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
/** Repository-location variables a hook or wrapper may have set; they would redirect every call. */
const INHERITED_REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

export interface RunOptions {
  cwd: string;
  env?: Record<string, string>;
  /** Written to stdin; stdin is closed immediately when omitted. */
  input?: string;
  timeoutMs?: number;
  /** Exit codes that are results, not failures. Default [0]. "any" accepts every exit code. */
  okCodes?: readonly number[] | "any";
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface ToolRunner {
  readonly tool: ToolName;
  /** Absolute path of the executable, or null when it is not installed. */
  resolve(): string | null;
  run(args: readonly string[], options: RunOptions): Promise<RunResult>;
}

export interface ToolRunnerDeps {
  env: Environment;
  /** Skips the PATH lookup. */
  path?: string;
  /** Environment added to every call, after `env`. */
  extraEnv?: Record<string, string>;
  /** Arguments placed before every call's own, such as `-c core.quotepath=false`. */
  baseArgs?: readonly string[];
}

export function createToolRunner(tool: ToolName, deps: ToolRunnerDeps): ToolRunner {
  let resolved: string | null = deps.path ?? null;
  const resolve = (): string | null => {
    resolved ??= findOnPath([tool], { env: deps.env });
    return resolved;
  };
  return {
    tool,
    resolve,
    async run(args, options) {
      const file = resolve();
      if (file === null) {
        throw new GitError(`${tool} was not found on PATH`, { code: "not_found" });
      }
      await assertDirectory(options.cwd);
      return execute(tool, file, [...(deps.baseArgs ?? []), ...args], {
        ...options,
        env: childEnvironment(deps.env, { ...deps.extraEnv, ...options.env }),
      });
    },
  };
}

export function childEnvironment(
  base: Environment,
  overrides: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !INHERITED_REPOSITORY_VARIABLES.includes(key.toUpperCase())) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

async function assertDirectory(cwd: string): Promise<void> {
  const info = await stat(cwd).catch(() => null);
  if (info === null || !info.isDirectory()) {
    throw new GitError(`Working directory does not exist: ${cwd}`, { code: "not_found" });
  }
}

interface ExecuteOptions extends RunOptions {
  env: Record<string, string>;
}

function execute(
  tool: ToolName,
  file: string,
  args: string[],
  options: ExecuteOptions,
): Promise<RunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const okCodes = options.okCodes ?? [0];
  const spawnOptions: ExecFileOptionsWithStringEncoding & { detached: boolean } = {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true,
    shell: false,
    detached: process.platform !== "win32",
  };
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      action();
    };
    const child = execFile(file, args, spawnOptions, (error, stdout, stderr) =>
      settle(() => {
        if (error === null) {
          resolve({ stdout, stderr, code: 0 });
          return;
        }
        const code = typeof error.code === "number" ? error.code : null;
        if (timedOut) {
          reject(timeoutFailure(tool, args, timeoutMs, stderr, error));
        } else if (code !== null && (okCodes === "any" || okCodes.includes(code))) {
          resolve({ stdout, stderr, code });
        } else {
          reject(failure(tool, args, error, stdout, stderr));
        }
      }),
    );
    const stopAfterDeadline = (): void => {
      timedOut = true;
      void stopProcessTree(child);
      const giveUp = (): void =>
        settle(() => reject(timeoutFailure(tool, args, timeoutMs, "", undefined)));
      timers.push(setTimeout(giveUp, KILL_GRACE_MS));
    };
    timers.push(setTimeout(stopAfterDeadline, timeoutMs));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  });
}

/** Ends git and everything it started (hooks, ssh, credential helpers); execFile alone only kills the first process. */
async function stopProcessTree(child: ChildProcess): Promise<void> {
  try {
    if (child.pid === undefined) child.kill();
    else await killTree(child.pid);
  } catch {
    child.kill("SIGKILL");
  }
}

function timeoutFailure(
  tool: ToolName,
  args: readonly string[],
  timeoutMs: number,
  stderr: string,
  cause: unknown,
): GitError {
  return new GitError(`${tool} ${firstCommand(args)} timed out after ${timeoutMs} ms`, {
    stderr,
    cause,
  });
}

function failure(
  tool: ToolName,
  args: readonly string[],
  error: ExecFileException,
  stdout: string,
  stderr: string,
): GitError {
  const label = `${tool} ${firstCommand(args)}`;
  if (error.code === MAX_BUFFER_CODE) {
    return new GitOutputTooLargeError(`${label} printed more than the output limit`, {
      cause: error,
    });
  }
  if (typeof error.code === "number") {
    return new GitError(`${label} failed (exit ${error.code})`, {
      stderr: stderr.trim() === "" ? stdout : stderr,
      exitCode: error.code,
      cause: error,
    });
  }
  return new GitError(`${label} could not run (${String(error.code ?? error.message)})`, {
    cause: error,
  });
}

function firstCommand(args: readonly string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "-c") index += 1;
    else if (!arg.startsWith("-")) return arg;
  }
  return "";
}
