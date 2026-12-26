import { ValidationError } from "@chorus/core";

import type { Backend, WrittenBackend } from "./backendModel.js";

export const CLAUDE_MANAGED_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
] as const;

export interface ClaudePatchResult {
  content: string;
  capturedOfficialModel: string | null | undefined;
  /** The managed env values the backend replaces; undefined when there are none to keep. */
  capturedOfficialEnv: Record<string, unknown> | undefined;
}

export interface ClaudeRestore {
  /** The env values saved before the switch. */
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
 * Takes the backend's values out and puts the owner's back. A value that is neither is a later
 * edit by the owner and stays.
 */
export function applyClaudeOfficialAccount(
  rawJson: string | null,
  restoreModel: string | null | undefined,
  { env: savedEnv = {}, written }: ClaudeRestore = {},
): string {
  const doc = parseJsonObject(rawJson, "Claude settings.json");
  const env = readStringRecord(doc.env);
  const replaceable = CLAUDE_MANAGED_ENV_KEYS.filter((key) => isFromBackend(env, key, written));
  for (const key of replaceable) {
    if (Object.hasOwn(savedEnv, key)) env[key] = savedEnv[key];
    else delete env[key];
  }
  if (Object.keys(env).length === 0) {
    delete doc.env;
  } else {
    doc.env = env;
  }

  const modelIsFromBackend = written == null || doc.model === written.modelName;
  if (typeof restoreModel === "string") {
    if (modelIsFromBackend || doc.model === undefined) doc.model = restoreModel;
  } else if (modelIsFromBackend && (restoreModel === null || written != null)) {
    delete doc.model;
  }

  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** True when the backend wrote this value, or when it took the owner's value away. */
function isFromBackend(
  env: Record<string, unknown>,
  key: (typeof CLAUDE_MANAGED_ENV_KEYS)[number],
  written: WrittenBackend | null | undefined,
): boolean {
  const value = env[key];
  if (written == null || value === undefined) return true;
  switch (key) {
    case "ANTHROPIC_MODEL":
      return value === written.modelName;
    case "CLAUDE_CODE_MAX_CONTEXT_TOKENS":
      return value === String(written.maxContextLength);
    default: {
      // A key belongs to the address it is sent to, so the three are judged together.
      const address = env.ANTHROPIC_BASE_URL;
      return (
        address === undefined ||
        (typeof address === "string" && trimSlashes(address) === trimSlashes(written.baseUrl))
      );
    }
  }
}

function managedValues(env: Record<string, unknown>): Record<string, unknown> | undefined {
  const present = CLAUDE_MANAGED_ENV_KEYS.filter((key) => env[key] !== undefined);
  return present.length === 0
    ? undefined
    : Object.fromEntries(present.map((key) => [key, env[key]]));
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
