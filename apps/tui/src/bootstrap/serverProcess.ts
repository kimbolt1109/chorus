import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { systemProgram } from "./systemPrograms.js";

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
  onLost(listener: (reason: string) => void): void;
}

export interface StartServerOptions {
  /** Absolute path to the built server entry (`apps/server/dist/index.js`). */
  readonly entry: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly platform?: NodeJS.Platform;
  readonly spawnFn?: typeof spawn;
  /** Ends a process and everything it started. */
  readonly killTreeFn?: (pid: number) => Promise<void>;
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
const SHUTDOWN_LINE = `${JSON.stringify({ type: "chorus.shutdown" })}\n`;

/**
 * Reads `chorus.ready`, the line that says which port the server got. Everything else the server
 * says there (`chorus.notify`, `chorus.busy`) is meant for the desktop shell and is dropped.
 */
export function parseReadyPort(line: string): number | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null) return null;
  const { type, port } = message as { type?: unknown; port?: unknown };
  if (type !== "chorus.ready" || typeof port !== "number") return null;
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

export interface FindServerEntryOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly exists?: (path: string) => boolean;
  /** Directory of the running module, injected so the search is testable. */
  readonly moduleDir?: string;
}

/**
 * Finds the built server next to this client. Checked in order: an explicit path, the current
 * directory and its ancestors (so `uriel` works from anywhere inside a checkout), then the layouts
 * the bundler produces.
 */
export function findServerEntry(options: FindServerEntryOptions): string | null {
  const { env } = options;
  const cwd = options.cwd ?? process.cwd();
  const exists = options.exists ?? existsSync;
  const moduleDir = options.moduleDir ?? dirname(fileURLToPath(import.meta.url));

  const explicit = (env.APP_SERVER_ENTRY ?? "").trim();
  if (explicit !== "") return exists(explicit) ? explicit : null;

  const candidates: string[] = [];
  let directory = resolve(cwd);
  for (let depth = 0; depth < 6; depth++) {
    candidates.push(join(directory, "apps", "server", "dist", "index.js"));
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  // Bundled: dist/index.js sits in apps/tui/dist. Source: src/bootstrap/*.ts.
  candidates.push(join(moduleDir, "..", "..", "server", "dist", "index.js"));
  candidates.push(join(moduleDir, "..", "..", "..", "server", "dist", "index.js"));
  candidates.push(join(moduleDir, "..", "..", "..", "..", "apps", "server", "dist", "index.js"));

  for (const candidate of candidates) {
    if (exists(candidate)) return resolve(candidate);
  }
  return null;
}

function serverEnv(env: NodeJS.ProcessEnv, sessionToken: string): NodeJS.ProcessEnv {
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
  return result;
}

/**
 * Starts node so that the server outlives a killed terminal for as long as it needs to end its
 * agents. On Windows libuv puts a direct child in a job that dies with its parent, and a detached
 * child has no console, so programs it starts open windows of their own. A hidden cmd.exe in
 * between avoids both. Elsewhere the server gets a process group of its own.
 */
function spawnServer(options: StartServerOptions, sessionToken: string): ServerChild {
  const spawnFn = options.spawnFn ?? spawn;
  const env = serverEnv(options.env, sessionToken);
  const cwd = options.cwd === undefined ? {} : { cwd: options.cwd };
  const stdio: ["pipe", "pipe", "pipe"] = ["pipe", "pipe", "pipe"];
  if ((options.platform ?? process.platform) !== "win32") {
    return spawnFn(process.execPath, [options.entry], { ...cwd, env, stdio, detached: true });
  }
  return spawnFn(
    systemProgram("cmd", options.env),
    ["/d", "/s", "/c", `""${process.execPath}" "${options.entry}""`],
    { ...cwd, env, stdio, windowsHide: true, windowsVerbatimArguments: true },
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

  const exited = new Promise<string>((done) => {
    child.once("exit", (code, signal) => {
      child.stdin.end();
      done(signal === null ? `exit code ${code ?? "unknown"}` : signal);
    });
  });
  const lastWords = (): string => {
    const text = stderr.trim();
    return text === "" ? "" : `\n${text.split("\n").slice(-5).join("\n")}`;
  };
  const killAll = async (): Promise<void> => {
    if (child.pid !== undefined) await killTree(child.pid);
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
      createInterface({ input: child.stdout }).on("line", (line) => {
        const reported = parseReadyPort(line);
        if (reported !== null) ready(reported);
      });
      child.once("error", reject);
      void exited.then(async (reason) => {
        await delay(STDERR_SETTLE_MS);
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
