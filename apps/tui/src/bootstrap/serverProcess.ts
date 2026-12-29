import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { systemProgram } from "./systemPrograms.js";

/**
 * Called when the server is gone for good. `next` says what the owner can do; without it, `reason` is
 * how the server that this terminal had started has ended.
 */
export type ServerLostListener = (reason: string, next?: string) => void;

/** A server this process started, and the way to stop it again. */
export interface StartedServer {
  readonly serverUrl: string;
  readonly sessionToken: string;
  readonly port: number;
  /**
   * Asks the server to end its agents and shut down, and ends whatever is left after a few seconds
   * by force; Ctrl+C meanwhile does that at once. Resolves to false when the server is still there.
   */
  stop(): Promise<boolean>;
  /** Calls back with the reason when the server ends, or has ended, without having been asked to. */
  onLost(listener: ServerLostListener): void;
}

/** Another program uses the data folder, so no second server may run on it. */
export class DataFolderInUse extends Error {
  constructor(
    message: string,
    /** False for an Uriel up to 0.2.11 or a program that has the database open. */
    readonly byUriel: boolean,
  ) {
    super(message);
  }
}

export interface StartServerOptions {
  /** Absolute path to the built server entry (`apps/server/dist/index.js`). */
  readonly entry: string;
  readonly env: NodeJS.ProcessEnv;
  /** The folder `uriel` was typed in: relative folders in `env` are meant from there. */
  readonly startDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly spawnFn?: typeof spawn;
  /** Ends a process and everything it started. */
  readonly killTreeFn?: (pid: number) => Promise<void>;
  /** Called when the data folder is in use and the server waits for it to become free. */
  readonly onWaiting?: () => void;
  readonly timeoutMs?: number;
  readonly stopGraceMs?: number;
}

type ServerChild = ChildProcessByStdio<Writable, Readable, Readable>;

const READY_TIMEOUT_MS = 20_000;
/** As long as the desktop shell waits: `STOP_GRACE` in apps/shell/src-tauri/src/server.rs. */
const STOP_GRACE_MS = 8_000;
const FORCED_EXIT_WAIT_MS = 2_000;
/** How long the last error lines may still arrive after the server has exited. */
const STDERR_SETTLE_MS = 100;
const STDERR_TAIL_CHARS = 8_000;
const LOOPBACK_HOST = "127.0.0.1";
/** The folders the server takes from its environment. */
const FOLDER_VARIABLES = ["APP_DATA_DIR", "APP_WEB_DIR", "APP_HOME_DIR"] as const;
const SHUTDOWN_LINE = `${JSON.stringify({ type: "chorus.shutdown" })}\n`;

/** What a starting server says on its stdout that matters here. */
export type StartReport =
  | { readonly type: "ready"; readonly port: number }
  | { readonly type: "waiting" }
  | { readonly type: "inUse"; readonly byUriel: boolean };

/**
 * Reads one line of the server's stdout. Everything else it says there (`chorus.notify`,
 * `chorus.busy`) is meant for the desktop shell and is dropped.
 */
export function parseStartReport(line: string): StartReport | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null) return null;
  const { type, port, byUriel } = message as Record<string, unknown>;
  if (type === "chorus.waiting") return { type: "waiting" };
  if (type === "chorus.inUse") return { type: "inUse", byUriel: byUriel === true };
  if (type !== "chorus.ready" || typeof port !== "number") return null;
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? { type: "ready", port } : null;
}

export interface FindServerEntryOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly exists?: (path: string) => boolean;
  /** Directory of the running module, injected so the search is testable. */
  readonly moduleDir?: string;
}

/** Where the built server of this client's own checkout is: `apps/server` beside `apps/tui`. */
export function ownServerEntry(moduleDir = dirname(fileURLToPath(import.meta.url))): string {
  // The bundle runs from apps/tui/dist, the source from apps/tui/src/bootstrap.
  const appDir = basename(moduleDir) === "dist" ? join(moduleDir, "..") : join(moduleDir, "../..");
  return resolve(appDir, "..", "server", "dist", "index.js");
}

/**
 * Finds the built server: the file `APP_SERVER_ENTRY` names, or the one beside this client. It
 * never looks in the folder `uriel` was typed in. That can be anybody's repository, and a file in it
 * would run as the owner.
 */
export function findServerEntry(options: FindServerEntryOptions): string | null {
  const exists = options.exists ?? existsSync;
  const explicit = (options.env.APP_SERVER_ENTRY ?? "").trim();
  const entry = explicit === "" ? ownServerEntry(options.moduleDir) : explicit;
  if (!exists(entry)) return null;
  return isAbsolute(entry) ? entry : resolve(entry);
}

/** The folder the server keeps its data in; the same rule as `loadConfig` in apps/server. */
export function serverDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = env.APP_DATA_DIR?.trim() ?? "";
  if (configured !== "") return configured;
  if (platform !== "win32") return join(homedir(), ".chorus");
  return join(env.APPDATA?.trim() || homedir(), "chorus");
}

function serverEnv(options: StartServerOptions, sessionToken: string): NodeJS.ProcessEnv {
  const { env } = options;
  const result: NodeJS.ProcessEnv = {
    ...env,
    APP_HOST: LOOPBACK_HOST,
    APP_PORT: "0",
    APP_LOG_LEVEL: env.APP_LOG_LEVEL ?? "warn",
    APP_SHELL_STDIO: "1",
    APP_SESSION_TOKEN: sessionToken,
  };
  delete result.APP_URIEL_URL;
  delete result.APP_SERVER_URL;
  for (const name of FOLDER_VARIABLES) {
    const folder = env[name]?.trim() ?? "";
    if (folder !== "") result[name] = resolve(options.startDir ?? process.cwd(), folder);
  }
  return result;
}

/**
 * Starts node so that the server outlives a killed terminal for as long as it needs to end its
 * agents. On Windows libuv puts a direct child in a job that dies with its parent, and a detached
 * child has no console, so programs it starts open windows of their own. A hidden cmd.exe in
 * between avoids both. Elsewhere the server gets a process group of its own.
 *
 * It runs in its data folder: in the folder `uriel` was typed in, Windows would let a repository's
 * own `cmd.exe` or `claude.cmd` answer when the server starts a program by name.
 */
function spawnServer(options: StartServerOptions, sessionToken: string): ServerChild {
  const spawnFn = options.spawnFn ?? spawn;
  const env = serverEnv(options, sessionToken);
  const cwd = serverDataDir(env);
  mkdirSync(cwd, { recursive: true });
  const stdio: ["pipe", "pipe", "pipe"] = ["pipe", "pipe", "pipe"];
  if ((options.platform ?? process.platform) !== "win32") {
    return spawnFn(process.execPath, [options.entry], { cwd, env, stdio, detached: true });
  }
  return spawnFn(
    systemProgram("cmd", options.env),
    ["/d", "/s", "/c", `""${process.execPath}" "${options.entry}""`],
    { cwd, env, stdio, windowsHide: true, windowsVerbatimArguments: true },
  );
}

/** Ends the server and everything it started: taskkill on Windows, the process group elsewhere. */
function killServerTree(pid: number, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((done) => {
    if (process.platform === "win32") {
      const args = ["/pid", String(pid), "/T", "/F"];
      execFile(systemProgram("taskkill", env), args, { windowsHide: true }, () => done());
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
    done();
  });
}

function delay(ms: number): Promise<false> {
  return new Promise((done) => {
    setTimeout(() => done(false), ms).unref();
  });
}

/**
 * Starts the built server on a free loopback port and waits until it listens. It is driven like the
 * desktop shell drives it, over stdin and stdout, so that it can be asked to stop; when this process
 * dies in any other way its end of stdin closes, and the server shuts down by itself.
 */
export async function startServer(options: StartServerOptions): Promise<StartedServer> {
  const sessionToken = randomBytes(32).toString("base64url");
  const killTree = options.killTreeFn ?? ((pid: number) => killServerTree(pid, options.env));
  const child = spawnServer(options, sessionToken);

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL_CHARS);
  });
  // The server may be gone before it is asked to stop; its exit is what counts.
  child.stdin.on("error", () => undefined);

  let hasExited = false;
  const exited = new Promise<string>((done) => {
    child.once("exit", (code, signal) => {
      hasExited = true;
      child.stdin.end();
      done(signal === null ? `exit code ${code ?? "unknown"}` : signal);
    });
  });
  const lastWords = (): string => {
    const text = stderr.trim();
    return text === "" ? "" : `\n${text.split("\n").slice(-5).join("\n")}`;
  };
  /** Not after the exit: from then on the system may give the process id to another program. */
  const killAll = async (): Promise<void> => {
    if (child.pid !== undefined && !hasExited) await killTree(child.pid);
  };

  let stopping: Promise<boolean> | null = null;
  async function shutDown(): Promise<boolean> {
    const gone = exited.then(() => true);
    let interrupt = (): void => undefined;
    const interrupted = new Promise<false>((done) => {
      interrupt = () => done(false);
    });
    process.on("SIGINT", interrupt);
    try {
      child.stdin.end(SHUTDOWN_LINE);
      const graceMs = options.stopGraceMs ?? STOP_GRACE_MS;
      if (await Promise.race([gone, interrupted, delay(graceMs)])) return true;
      await killAll();
      return await Promise.race([gone, delay(FORCED_EXIT_WAIT_MS)]);
    } finally {
      process.off("SIGINT", interrupt);
    }
  }

  const timeoutMs = options.timeoutMs ?? READY_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const port = await new Promise<number>((ready, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`The Uriel server did not start within ${timeoutMs} ms.${lastWords()}`));
      }, timeoutMs);
      let inUse: { readonly byUriel: boolean } | null = null;
      createInterface({ input: child.stdout }).on("line", (line) => {
        const report = parseStartReport(line);
        if (report?.type === "ready") ready(report.port);
        else if (report?.type === "waiting") options.onWaiting?.();
        else if (report?.type === "inUse") inUse = report;
      });
      child.once("error", reject);
      void exited.then(async (reason) => {
        await delay(STDERR_SETTLE_MS);
        if (inUse !== null) {
          const sentence = stderr.trim().split("\n").at(-1) ?? "";
          reject(new DataFolderInUse(sentence, inUse.byUriel));
        }
        reject(new Error(`The Uriel server exited before it was ready (${reason}).${lastWords()}`));
      });
    });
    return {
      serverUrl: `http://${LOOPBACK_HOST}:${port}`,
      sessionToken,
      port,
      stop: () => (stopping ??= shutDown()),
      onLost(listener) {
        void exited.then(async (reason) => {
          if (stopping !== null) return;
          await delay(STDERR_SETTLE_MS);
          listener(`${reason}${lastWords()}`);
        });
      },
    };
  } catch (error) {
    await killAll();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
