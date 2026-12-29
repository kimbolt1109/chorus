import { ValidationError } from "@chorus/core";

import type { Backend, WrittenBackend } from "./backendModel.js";

export const CLAUDE_MANAGED_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
] as const;

/** A key belongs to the address it is sent to, so these three move together or not at all. */
const ADDRESS_AND_KEYS: ReadonlySet<string> = new Set([
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
]);

export interface ClaudePatchResult {
  content: string;
  capturedOfficialModel: string | null | undefined;
  /** The managed env values the backend replaces; undefined when it replaced another backend. */
  capturedOfficialEnv: Record<string, unknown> | undefined;
}

export interface ClaudeRestore {
  /** The env values saved before the switch; undefined when they were not saved. */
  env?: Record<string, unknown> | undefined;
  /** The backend in use. Without it every managed value counts as written by the backend. */
  written?: WrittenBackend | null | undefined;
}

export interface ClaudeConfigInspection {
  hasCustomProvider: boolean;
  baseUrl: string | null;
  model: string | null;
  maxContextLength: number | null;
}

export function applyClaudeCustomProvider(
  rawJson: string | null,
  profile: Backend,
  alreadyInCustomMode: boolean,
): ClaudePatchResult {
  const doc = parseJsonObject(rawJson, "Claude settings.json");
  const existingModel = typeof doc.model === "string" ? doc.model : null;
  const capturedOfficialModel = alreadyInCustomMode ? undefined : existingModel;

  const env = readStringRecord(doc.env);
  const capturedOfficialEnv = alreadyInCustomMode ? undefined : managedValues(env);
  env.ANTHROPIC_BASE_URL = profile.baseUrl;
  env.ANTHROPIC_MODEL = profile.modelName;

  if (profile.claudeAuthMode === "api_key") {
    env.ANTHROPIC_API_KEY = profile.authToken;
    delete env.ANTHROPIC_AUTH_TOKEN;
  } else {
    env.ANTHROPIC_AUTH_TOKEN = profile.authToken;
    delete env.ANTHROPIC_API_KEY;
  }

  if (profile.maxContextLength !== null) {
    env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(profile.maxContextLength);
  } else {
    delete env.CLAUDE_CODE_MAX_CONTEXT_TOKENS;
  }

  doc.env = env;
  doc.model = profile.modelName;

  return {
    content: `${JSON.stringify(doc, null, 2)}\n`,
    capturedOfficialModel,
    capturedOfficialEnv,
  };
}

/**
 * Puts the saved values back while the file is still on the backend: a model picked since then was
 * picked for the backend. Once the file names another address, that setup stays with its keys, and
 * only values the backend wrote are replaced. The same goes for a value that was never saved.
 */
export function applyClaudeOfficialAccount(
  rawJson: string | null,
  restoreModel: string | null | undefined,
  { env: savedEnv, written }: ClaudeRestore = {},
): string {
  const doc = parseJsonObject(rawJson, "Claude settings.json");
  const env = readStringRecord(doc.env);
  const onBackend = isBackendAddress(env.ANTHROPIC_BASE_URL, written);
  for (const key of CLAUDE_MANAGED_ENV_KEYS) {
    const isReplaced = ADDRESS_AND_KEYS.has(key)
      ? onBackend
      : (onBackend && savedEnv !== undefined) || isWrittenValue(key, env[key], written);
    if (!isReplaced) continue;
    if (savedEnv !== undefined && Object.hasOwn(savedEnv, key)) env[key] = savedEnv[key];
    else delete env[key];
  }
  if (Object.keys(env).length === 0) {
    delete doc.env;
  } else {
    doc.env = env;
  }

  if (
    (onBackend && restoreModel !== undefined) ||
    (written != null && doc.model === written.modelName)
  ) {
    if (typeof restoreModel === "string") doc.model = restoreModel;
    else delete doc.model;
  }

  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** False once the file names an address that is not the backend's, so another setup is in use. */
export function isClaudeOnBackend(
  rawJson: string | null,
  written: WrittenBackend | null | undefined,
): boolean {
  const env = readStringRecord(parseJsonObject(rawJson, "Claude settings.json").env);
  return isBackendAddress(env.ANTHROPIC_BASE_URL, written);
}

function isBackendAddress(address: unknown, written: WrittenBackend | null | undefined): boolean {
  if (written == null || address === undefined) return true;
  return typeof address === "string" && trimSlashes(address) === trimSlashes(written.baseUrl);
}

/** True when the value is as the backend left it: what it wrote, or missing if it wrote none. */
function isWrittenValue(
  key: string,
  value: unknown,
  written: WrittenBackend | null | undefined,
): boolean {
  if (written == null) return true;
  if (key === "ANTHROPIC_MODEL") return value === written.modelName;
  const { maxContextLength } = written;
  return value === (maxContextLength === null ? undefined : String(maxContextLength));
}

function managedValues(env: Record<string, unknown>): Record<string, unknown> {
  const present = CLAUDE_MANAGED_ENV_KEYS.filter((key) => env[key] !== undefined);
  return Object.fromEntries(present.map((key) => [key, env[key]]));
}

function trimSlashes(address: string): string {
  return address.replace(/\/+$/, "");
}

export function inspectClaudeConfig(rawJson: string | null): ClaudeConfigInspection {
  if (rawJson === null || rawJson.trim().length === 0) {
    return { hasCustomProvider: false, baseUrl: null, model: null, maxContextLength: null };
  }
  try {
    const doc = parseJsonObject(rawJson, "Claude settings.json");
    const env = isPlainRecord(doc.env) ? doc.env : {};
    const baseUrl = typeof env.ANTHROPIC_BASE_URL === "string" ? env.ANTHROPIC_BASE_URL : null;
    const model =
      typeof env.ANTHROPIC_MODEL === "string"
        ? env.ANTHROPIC_MODEL
        : typeof doc.model === "string"
          ? doc.model
          : null;
    const rawContext =
      typeof env.CLAUDE_CODE_MAX_CONTEXT_TOKENS === "string"
        ? Number(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS)
        : null;
    const maxContextLength =
      rawContext !== null && Number.isInteger(rawContext) && rawContext > 0 ? rawContext : null;

    return {
      hasCustomProvider:
        baseUrl !== null ||
        typeof env.ANTHROPIC_AUTH_TOKEN === "string" ||
        typeof env.ANTHROPIC_API_KEY === "string",
      baseUrl,
      model,
      maxContextLength,
    };
  } catch {
    return { hasCustomProvider: false, baseUrl: null, model: null, maxContextLength: null };
  }
}

function parseJsonObject(rawJson: string | null, label: string): Record<string, unknown> {
  if (rawJson === null || rawJson.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    // The parser's own message can quote part of the file, and so a token: name the file only.
    throw new ValidationError(`${label} is not valid JSON`);
  }
  if (!isPlainRecord(parsed)) {
    throw new ValidationError(`${label} root must be a JSON object`);
  }
  return { ...parsed };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? { ...value } : {};
}
