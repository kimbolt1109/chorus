import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Config {
  /** Port the HTTP server listens on. */
  port: number;
  /** Interface to bind. `127.0.0.1` by default; any other host requires a session token. */
  host: string;
  /** Directory Chorus owns: SQLite database, attachments, per-profile adapter state. */
  dataDir: string;
  /** Log level for the structured logger. */
  logLevel: LogLevel;
  /** Token browsers and paired devices must present; minted per process when not configured. */
  sessionToken: string;
  /** Directory served for `/`; null skips static serving. */
  webDir: string | null;
  /** Base URL used in pairing links when configured, or default display origin. */
  publicUrl: string;
  /** True when `APP_PUBLIC_URL` was explicitly set in the environment. */
  publicUrlExplicit?: boolean;
  /**
   * True when the desktop shell (the Tauri app) started this process and talks to
   * it as lines of JSON on stdin and stdout (`APP_SHELL_STDIO=1`). Absent means false.
   */
  shellStdio?: boolean;
  /**
   * Home folder whose tool records and settings files Uriel reads and writes (`~/.claude`,
   * `~/.codex`, OpenCode, Qwen, Switchboard). From `APP_HOME_DIR`; absent means the user's home.
   */
  homeDir?: string;
  /** The process environment, read once here and handed to git, the pty and provider CLIs. */
  env: NodeJS.ProcessEnv;
}

export interface LoadConfigDeps {
  /** Injectable existence check so unit tests stay independent of build outputs on disk. */
  fileExists?: (path: string) => boolean;
  /** Candidate directory checked when `APP_WEB_DIR` is unset. */
  defaultWebDir?: string;
  /** Override platform for testing default dataDir resolution. */
  platform?: NodeJS.Platform;
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const DEFAULT_PORT = 3001;
const DEFAULT_HOST = "127.0.0.1";
const MIN_TOKEN_BYTES = 32;
// Never inherited by terminals, Git or agents: the session secret; the flag Electron hosts
// (VS Code among them) set to run Node, which would make any Electron app started from a Uriel
// terminal run as plain Node instead of opening; the folder the desktop app gives Node for the
// server's compiled code, which other Node programs would fill with theirs; APP_SHELL_STDIO, which a
// Uriel server started by one of them would take for its own and shut down as soon as its input is
// closed; and the switch of `ignoreProgramsInWorkingFolder` below, with which a build script that an
// agent calls as `build.cmd` would no longer be found.
const CHILD_ENV_EXCLUDED = new Set([
  "APP_SESSION_TOKEN",
  "APP_SHELL_STDIO",
  "ELECTRON_RUN_AS_NODE",
  "NODE_COMPILE_CACHE",
  "NODEFAULTCURRENTDIRECTORYINEXEPATH",
]);
const DEFAULT_WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");

/**
 * Stops Windows from running a program that lies in the folder this server was started from, which
 * may be a project somebody else wrote. The commands Uriel starts itself inherit it; agents,
 * terminals and git get `Config.env`, which leaves it out.
 */
export function ignoreProgramsInWorkingFolder(env: NodeJS.ProcessEnv = process.env): void {
  env.NoDefaultCurrentDirectoryInExePath = "1";
}

/**
 * Takes the compile cache folder out of this process's own environment, for the children that are
 * started without one of their own. Node has read the folder at its start and keeps using it.
 */
export function forgetCompileCacheFolder(env: NodeJS.ProcessEnv = process.env): void {
  delete env.NODE_COMPILE_CACHE;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  deps: LoadConfigDeps = {},
): Config {
  const port = parsePort(env.APP_PORT);
  const rawHost = env.APP_HOST?.trim() || DEFAULT_HOST;
  const host = rawHost.replace(/^\[([^\]]+)\]$/, "$1");
  const configuredToken = env.APP_SESSION_TOKEN?.trim() ?? "";

  if (isRemoteHost(host) && configuredToken.length < MIN_TOKEN_BYTES) {
    throw new Error(
      `APP_HOST=${host} binds beyond loopback; set APP_SESSION_TOKEN to a secret of at least ${MIN_TOKEN_BYTES} bytes`,
    );
  }

  const configuredPublicUrl = env.APP_PUBLIC_URL?.trim().replace(/\/+$/, "") ?? "";
  const platform = deps.platform ?? process.platform;
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (CHILD_ENV_EXCLUDED.has(key.toUpperCase())) delete childEnv[key];
  }

  return {
    port,
    host,
    dataDir: env.APP_DATA_DIR?.trim() || defaultDataDir(env, platform),
    logLevel: parseLogLevel(env.APP_LOG_LEVEL),
    sessionToken:
      configuredToken.length > 0 ? configuredToken : randomBytes(32).toString("base64url"),
    webDir: resolveWebDir(env.APP_WEB_DIR, deps),
    publicUrl:
      configuredPublicUrl.length > 0 ? configuredPublicUrl : `http://${displayHost(host)}:${port}`,
    publicUrlExplicit: configuredPublicUrl.length > 0,
    shellStdio: parseFlag(env.APP_SHELL_STDIO),
    ...(env.APP_HOME_DIR?.trim() ? { homeDir: env.APP_HOME_DIR.trim() } : {}),
    env: childEnv,
  };
}

function parseFlag(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase();
  return value === "1" || value === "true";
}

function resolveWebDir(raw: string | undefined, deps: LoadConfigDeps): string | null {
  const configured = raw?.trim() ?? "";
  if (configured.length > 0) return configured;
  const candidate = deps.defaultWebDir ?? DEFAULT_WEB_DIR;
  const fileExists = deps.fileExists ?? existsSync;
  return fileExists(join(candidate, "index.html")) ? candidate : null;
}

function parsePort(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === "") return DEFAULT_PORT;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`APP_PORT must be an integer between 0 and 65535, got "${raw}"`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`APP_PORT must be an integer between 0 and 65535, got "${raw}"`);
  }
  return port;
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined || raw.trim() === "") return "info";
  const level = raw.trim().toLowerCase();
  if (!LOG_LEVELS.includes(level as LogLevel)) {
    throw new Error(`APP_LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}, got "${raw}"`);
  }
  return level as LogLevel;
}

function defaultDataDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    return appData !== undefined && appData !== ""
      ? join(appData, "chorus")
      : join(homedir(), "chorus");
  }
  return join(homedir(), ".chorus");
}

function displayHost(host: string): string {
  if (host === "0.0.0.0" || host === "::") return "127.0.0.1";
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function isRemoteHost(host: string): boolean {
  return host !== "127.0.0.1" && host.toLowerCase() !== "localhost" && host !== "::1";
}
