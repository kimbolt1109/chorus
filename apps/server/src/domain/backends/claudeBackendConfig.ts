import { ValidationError } from "@chorus/core";

import type { Backend } from "./backendModel.js";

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
  };
}

export function applyClaudeOfficialAccount(
  rawJson: string | null,
  restoreModel: string | null | undefined,
): string {
  const doc = parseJsonObject(rawJson, "Claude settings.json");

  if (isPlainRecord(doc.env)) {
    const env = { ...doc.env };
    for (const key of CLAUDE_MANAGED_ENV_KEYS) {
      delete env[key];
    }
    if (Object.keys(env).length === 0) {
      delete doc.env;
    } else {
      doc.env = env;
    }
  }

  if (restoreModel !== undefined) {
    if (restoreModel === null) {
      delete doc.model;
    } else {
      doc.model = restoreModel;
    }
  }

  return `${JSON.stringify(doc, null, 2)}\n`;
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
