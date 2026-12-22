import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A server this process started, and the way to stop it again. */
export interface StartedServer {
  readonly serverUrl: string;
  readonly sessionToken: string;
  readonly port: number;
  stop(): void;
}

export interface StartServerOptions {
  /** Absolute path to the built server entry (`apps/server/dist/index.js`). */
  readonly entry: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly spawnFn?: typeof spawn;
  readonly timeoutMs?: number;
  /** Extra arguments after the entry, unused today but kept for `--port`. */
  readonly args?: readonly string[];
}

const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Reads the launch line the server prints when it is not driven by the desktop shell:
 * `Chorus listening at http://127.0.0.1:41234/#token=…`. Uriel and Chorus are accepted because
 * older builds print the former name.
 */
export function parseLaunchLine(
  line: string,
): { serverUrl: string; sessionToken: string; port: number } | null {
  const match = /(?:Chorus|Uriel) listening at (https?:\/\/\S+?)\/#token=(\S+)/.exec(line);
  if (match === null) return null;
  const serverUrl = match[1] ?? "";
  const sessionToken = match[2] ?? "";
  if (serverUrl === "" || sessionToken === "") return null;
  let port = 0;
  try {
    port = Number(new URL(serverUrl).port);
  } catch {
    return null;
  }
  return { serverUrl, sessionToken, port };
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

/**
 * Starts the built server on an ephemeral port and waits for its launch line. The child is killed
 * on every exit path, so quitting the terminal never leaves a server behind.
 */
export async function startServer(options: StartServerOptions): Promise<StartedServer> {
  const spawnFn = options.spawnFn ?? spawn;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    APP_PORT: "0",
    APP_LOG_LEVEL: options.env.APP_LOG_LEVEL ?? "warn",
  };
  delete env.APP_SHELL_STDIO;
  delete env.APP_URIEL_URL;
  delete env.APP_SERVER_URL;
  delete env.APP_SESSION_TOKEN;

  const child = spawnFn(process.execPath, [options.entry, ...(options.args ?? [])], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  return await new Promise<StartedServer>((resolvePromise, reject) => {
    let settled = false;
    let buffer = "";
    let stderr = "";

    const cleanupExit = (): void => {
      process.off("exit", onExit);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    };
    const kill = (): void => {
      if (!child.killed) child.kill();
    };
    const onExit = (): void => {
      cleanupExit();
      kill();
    };
    const onSignal = (): void => {
      cleanupExit();
      kill();
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupExit();
      kill();
      reject(new Error(`The Uriel server did not start within ${timeoutMs} ms.${stderrTail()}`));
    }, timeoutMs);
    timer.unref?.();

    function stderrTail(): string {
      const text = stderr.trim();
      return text === "" ? "" : `\n${text.split("\n").slice(-5).join("\n")}`;
    }

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const parsed = parseLaunchLine(line);
        if (parsed !== null && !settled) {
          settled = true;
          clearTimeout(timer);
          process.on("exit", onExit);
          process.on("SIGINT", onSignal);
          process.on("SIGTERM", onSignal);
          resolvePromise({
            serverUrl: parsed.serverUrl,
            sessionToken: parsed.sessionToken,
            port: parsed.port,
            stop: () => {
              cleanupExit();
              kill();
            },
          });
          return;
        }
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000);
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupExit();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupExit();
      reject(
        new Error(
          `The Uriel server exited before it was ready (${signal ?? code ?? "unknown"}).${stderrTail()}`,
        ),
      );
    });
  });
}
