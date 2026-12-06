import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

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
  /** Base URL used in pairing links. */
  publicUrl: string;
  /** The process environment, read once here and handed to git, the pty and provider CLIs. */
  env: NodeJS.ProcessEnv;
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
const DEFAULT_PORT = 3001;
const DEFAULT_HOST = "127.0.0.1";
const MIN_TOKEN_BYTES = 32;

export interface LoadConfigOptions {
  /** Environment to read; tests pass a throwaway one. */
  env?: NodeJS.ProcessEnv;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = parsePort(env.APP_PORT);
  const host = env.APP_HOST?.trim() || DEFAULT_HOST;
  const configuredToken = env.APP_SESSION_TOKEN?.trim() ?? "";

  if (isRemoteHost(host) && configuredToken.length < MIN_TOKEN_BYTES) {
    throw new Error(
      `APP_HOST=${host} binds beyond loopback; set APP_SESSION_TOKEN to a secret of at least ${MIN_TOKEN_BYTES} bytes`,
    );
  }

  return {
    port,
    host,
    dataDir: env.APP_DATA_DIR?.trim() || defaultDataDir(env),
    logLevel: parseLogLevel(env.APP_LOG_LEVEL),
    sessionToken:
      configuredToken.length > 0 ? configuredToken : randomBytes(32).toString("base64url"),
    webDir: env.APP_WEB_DIR?.trim() || null,
    publicUrl: env.APP_PUBLIC_URL?.trim() || `http://${displayHost(host)}:${port}`,
    env,
  };
}

function parsePort(raw: string | undefined): number {
  const text = raw ?? String(DEFAULT_PORT);
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`APP_PORT must be an integer between 0 and 65535, got "${text}"`);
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

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  return join(env.APPDATA ?? homedir(), "chorus");
}

function displayHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}

function isRemoteHost(host: string): boolean {
  return host !== "127.0.0.1" && host !== "localhost" && host !== "::1";
}
