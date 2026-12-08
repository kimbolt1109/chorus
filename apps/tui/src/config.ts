import { ValidationError } from "@chorus/core";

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
  };
}
