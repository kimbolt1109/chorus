import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DesktopLogLevel = "debug" | "info" | "warn" | "error";

export type QuitMode = "direct" | "confirm";

export interface DesktopConfig {
  /** Directory Chorus owns: SQLite database, window state, attachments, and adapter state. */
  dataDir: string;
  /** Entry script for the bundled @chorus/server process. */
  serverEntry: string;
  /** Built web UI directory served by @chorus/server. */
  webDir: string;
  /** Structured log level forwarded to the server. */
  logLevel: DesktopLogLevel;
  /** Server loopback port; 0 allocates an ephemeral port on each launch. */
  port: number;
  /** Whether quitting exits directly or prompts for confirmation. */
  quitMode: QuitMode;
  /** Fresh 256-bit token minted per desktop launch for server and renderer auth. */
  sessionToken: string;
  /** Environment snapshot forwarded to the managed server process. */
  env: NodeJS.ProcessEnv;
}

export interface LoadDesktopConfigOptions {
  /** Environment to read; tests pass an isolated object. */
  env?: NodeJS.ProcessEnv;
  /** Base directory used to resolve sibling server/web paths (defaults to dist/ or src/). */
  baseDir?: string;
}

const LOG_LEVELS: readonly DesktopLogLevel[] = ["debug", "info", "warn", "error"];
const QUIT_MODES: readonly QuitMode[] = ["direct", "confirm"];
const DEFAULT_PORT = 0;
const SESSION_TOKEN_BYTES = 32;

export function loadDesktopConfig(options: LoadDesktopConfigOptions = {}): DesktopConfig {
  const env = options.env ?? process.env;
  const baseDir = options.baseDir ?? dirname(fileURLToPath(import.meta.url));

  const dataDir = readNonEmpty(env.APP_DATA_DIR) ?? defaultDataDir(env);
  const serverEntry =
    readNonEmpty(env.APP_SERVER_ENTRY) ??
    resolve(baseDir, "..", "..", "server", "dist", "index.js");
  const webDir = readNonEmpty(env.APP_WEB_DIR) ?? resolve(baseDir, "..", "..", "web", "dist");
  const logLevel = parseLogLevel(env.APP_LOG_LEVEL);
  const port = parsePort(env.APP_PORT);
  const quitMode = parseQuitMode(env.APP_QUIT_MODE);

  return {
    dataDir,
    serverEntry,
    webDir,
    logLevel,
    port,
    quitMode,
    sessionToken: randomBytes(SESSION_TOKEN_BYTES).toString("base64url"),
    env: { ...env },
  };
}

function readNonEmpty(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  return join(readNonEmpty(env.APPDATA) ?? homedir(), "chorus");
}

function parsePort(raw: string | undefined): number {
  const trimmed = readNonEmpty(raw);
  if (trimmed === null) return DEFAULT_PORT;
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`APP_PORT must be an integer between 0 and 65535, got "${raw ?? ""}"`);
  }
  return port;
}

function parseLogLevel(raw: string | undefined): DesktopLogLevel {
  const trimmed = readNonEmpty(raw);
  if (trimmed === null) return "info";
  const level = trimmed.toLowerCase();
  if (!LOG_LEVELS.includes(level as DesktopLogLevel)) {
    throw new Error(`APP_LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}, got "${raw ?? ""}"`);
  }
  return level as DesktopLogLevel;
}

function parseQuitMode(raw: string | undefined): QuitMode {
  const trimmed = readNonEmpty(raw);
  if (trimmed === null) return "direct";
  const mode = trimmed.toLowerCase();
  if (!QUIT_MODES.includes(mode as QuitMode)) {
    throw new Error(`APP_QUIT_MODE must be one of ${QUIT_MODES.join(", ")}, got "${raw ?? ""}"`);
  }
  return mode as QuitMode;
}
