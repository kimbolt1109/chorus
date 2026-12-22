import { ValidationError } from "@chorus/core";

/** Default loopback URL: a port the desktop app does not use, so a stray server never answers. */
export const DEFAULT_SERVER_URL = "http://127.0.0.1:4317";

const EXCLUDED_CHILD_ENV = new Set(["APP_SESSION_TOKEN", "ELECTRON_RUN_AS_NODE"]);

export interface TuiConfig {
  /** Normalized base URL for HTTP and WebSocket requests (no trailing slash). */
  readonly serverUrl: string;
  /** Optional session token sent as query param on /ws and Bearer header on HTTP. */
  readonly sessionToken: string | null;
  /** True when NO_COLOR is set to a non-empty value. */
  readonly noColor: boolean;
  /** Sanitized environment handed to attached external TUI processes. */
  readonly env: NodeJS.ProcessEnv;
  /** True when the URL came from the environment, so it must be honoured rather than replaced. */
  readonly explicitUrl: boolean;
  /** True when `uriel` may start its own server. `--no-start` and `APP_URIEL_AUTOSTART=0` clear it. */
  readonly autoStart: boolean;
  /** An explicit server entry point, from `APP_SERVER_ENTRY`. */
  readonly serverEntry: string | null;
}

function parseFlag(raw: string | undefined, fallback: boolean): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === undefined || value === "") return fallback;
  return !(value === "0" || value === "false" || value === "no" || value === "off");
}

function readTrimmed(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Validates and normalizes the Uriel server HTTP(S) base URL. */
export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    throw new ValidationError(`Invalid Uriel server URL: "${raw}"`, { cause: error });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError(
      `Unsupported Uriel server protocol "${parsed.protocol}"; expected http: or https:`,
    );
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new ValidationError(`Uriel server URL must not contain query or hash: "${raw}"`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

function sanitizeChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (EXCLUDED_CHILD_ENV.has(key.toUpperCase())) continue;
    result[key] = value;
  }
  return result;
}

/**
 * Loads TUI & CLI configuration from environment variables.
 * This is the only module in @chorus/tui allowed to read `process.env`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): TuiConfig {
  const rawUrl = readTrimmed(env.APP_URIEL_URL) ?? readTrimmed(env.APP_SERVER_URL);
  const serverUrl = normalizeServerUrl(rawUrl ?? DEFAULT_SERVER_URL);
  const sessionToken = readTrimmed(env.APP_SESSION_TOKEN);
  const noColor = readTrimmed(env.NO_COLOR) !== null;

  return {
    serverUrl,
    sessionToken,
    noColor,
    env: sanitizeChildEnv(env),
    explicitUrl: rawUrl !== null,
    autoStart: parseFlag(env.APP_URIEL_AUTOSTART, true),
    serverEntry: readTrimmed(env.APP_SERVER_ENTRY),
  };
}
