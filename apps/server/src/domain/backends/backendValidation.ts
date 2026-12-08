import { ValidationError } from "@chorus/core";

import {
  BACKEND_CLI_IDS,
  type ClaudeAuthMode,
  type BackendCliId,
  type CodexWireApi,
  type MaskedBackend,
  type OpenCodeProtocol,
  type BackendInput,
  type Backend,
  type BackendUpdateInput,
  type QwenAuthType,
  type QwenProtocol,
} from "./backendModel.js";

const CLAUDE_AUTH_MODES = new Set<ClaudeAuthMode>(["auth_token", "api_key"]);
const CODEX_WIRE_APIS = new Set<CodexWireApi>(["responses", "chat"]);
const OPENCODE_PROTOCOLS = new Set<OpenCodeProtocol>(["openai-compatible", "anthropic"]);
const QWEN_PROTOCOLS = new Set<QwenProtocol>(["openai", "openai-responses", "anthropic", "gemini"]);
const QWEN_AUTH_TYPES = new Set<QwenAuthType>(["bearer", "api-key", "google-api-key"]);

const MIN_CONTEXT_LENGTH = 1024;
const MAX_CONTEXT_LENGTH = 10_000_000;

export function isCliId(value: unknown): value is BackendCliId {
  return typeof value === "string" && (BACKEND_CLI_IDS as readonly string[]).includes(value);
}

export function validateProviderInput(cliId: BackendCliId, raw: unknown): BackendInput {
  const obj = assertObject(raw, "Provider payload must be an object");
  const name = parseRequiredString(obj.name, "Provider name", 80);
  const baseUrl = parseBaseUrl(obj.baseUrl);
  const modelName = parseRequiredString(obj.modelName, "Model name", 200);
  const authToken = parseRequiredString(obj.authToken, "Auth token", 4096);
  const maxContextLength = parseOptionalContextLength(obj.maxContextLength);

  return {
    name,
    baseUrl,
    modelName,
    authToken,
    maxContextLength,
    ...parseCliSpecificOptions(cliId, obj),
  };
}

export function validateProviderUpdateInput(cliId: BackendCliId, raw: unknown): BackendUpdateInput {
  const obj = assertObject(raw, "Provider update payload must be an object");
  const result: BackendUpdateInput = {};

  if (obj.name !== undefined) {
    result.name = parseRequiredString(obj.name, "Provider name", 80);
  }
  if (obj.baseUrl !== undefined) {
    result.baseUrl = parseBaseUrl(obj.baseUrl);
  }
  if (obj.modelName !== undefined) {
    result.modelName = parseRequiredString(obj.modelName, "Model name", 200);
  }
  if (obj.authToken !== undefined) {
    if (typeof obj.authToken !== "string") {
      throw new ValidationError("Auth token must be a string");
    }
    const trimmed = obj.authToken.trim();
    if (trimmed.length > 0) {
      if (trimmed.length > 4096) {
        throw new ValidationError("Auth token is too long");
      }
      result.authToken = trimmed;
    }
  }
  if (obj.maxContextLength !== undefined) {
    result.maxContextLength = parseOptionalContextLength(obj.maxContextLength);
  }

  return {
    ...result,
    ...parseCliSpecificOptions(cliId, obj),
  };
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

export function toMaskedProviderProfile(profile: Backend): MaskedBackend {
  const { authToken, ...rest } = profile;
  return {
    ...rest,
    authTokenMasked: maskSecret(authToken),
    hasAuthToken: authToken.trim().length > 0,
  };
}

export function slugifyProviderId(id: string): string {
  const cleaned = id
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/_+/g, "_")
    .slice(0, 40);
  return `switchboard_${cleaned.length > 0 ? cleaned : "custom"}`;
}

function assertObject(raw: unknown, message: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ValidationError(message);
  }
  return raw as Record<string, unknown>;
}

function parseRequiredString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${label} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${label} cannot be blank`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or fewer`);
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new ValidationError(`${label} cannot contain line breaks`);
  }
  return trimmed;
}

function parseBaseUrl(value: unknown): string {
  const raw = parseRequiredString(value, "Base URL", 2048);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ValidationError("Base URL must be a valid http:// or https:// URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError("Base URL must start with http:// or https://");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ValidationError("Base URL must not embed credentials");
  }
  return raw.replace(/\/+$/, "");
}

function parseOptionalContextLength(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < MIN_CONTEXT_LENGTH || parsed > MAX_CONTEXT_LENGTH) {
    throw new ValidationError(
      `Max context length must be an integer between ${MIN_CONTEXT_LENGTH} and ${MAX_CONTEXT_LENGTH}`,
    );
  }
  return parsed;
}

function parseCliSpecificOptions(
  cliId: BackendCliId,
  obj: Record<string, unknown>,
): Pick<
  BackendUpdateInput,
  "claudeAuthMode" | "codexWireApi" | "openCodeProtocol" | "qwenProtocol" | "qwenAuthType"
> {
  const out: Pick<
    BackendUpdateInput,
    "claudeAuthMode" | "codexWireApi" | "openCodeProtocol" | "qwenProtocol" | "qwenAuthType"
  > = {};

  if (cliId === "claude" && obj.claudeAuthMode !== undefined) {
    if (
      typeof obj.claudeAuthMode !== "string" ||
      !CLAUDE_AUTH_MODES.has(obj.claudeAuthMode as ClaudeAuthMode)
    ) {
      throw new ValidationError('Claude auth mode must be "auth_token" or "api_key"');
    }
    out.claudeAuthMode = obj.claudeAuthMode as ClaudeAuthMode;
  }

  if (cliId === "codex" && obj.codexWireApi !== undefined) {
    if (
      typeof obj.codexWireApi !== "string" ||
      !CODEX_WIRE_APIS.has(obj.codexWireApi as CodexWireApi)
    ) {
      throw new ValidationError('Codex wire API must be "responses" or "chat"');
    }
    out.codexWireApi = obj.codexWireApi as CodexWireApi;
  }

  if (cliId === "opencode" && obj.openCodeProtocol !== undefined) {
    if (
      typeof obj.openCodeProtocol !== "string" ||
      !OPENCODE_PROTOCOLS.has(obj.openCodeProtocol as OpenCodeProtocol)
    ) {
      throw new ValidationError('OpenCode protocol must be "openai-compatible" or "anthropic"');
    }
    out.openCodeProtocol = obj.openCodeProtocol as OpenCodeProtocol;
  }

  if (cliId === "qwen" && obj.qwenProtocol !== undefined) {
    if (
      typeof obj.qwenProtocol !== "string" ||
      !QWEN_PROTOCOLS.has(obj.qwenProtocol as QwenProtocol)
    ) {
      throw new ValidationError(
        'Qwen protocol must be "openai", "openai-responses", "anthropic", or "gemini"',
      );
    }
    out.qwenProtocol = obj.qwenProtocol as QwenProtocol;
  }

  if (cliId === "qwen" && obj.qwenAuthType !== undefined) {
    if (
      typeof obj.qwenAuthType !== "string" ||
      !QWEN_AUTH_TYPES.has(obj.qwenAuthType as QwenAuthType)
    ) {
      throw new ValidationError('Qwen auth type must be "bearer", "api-key", or "google-api-key"');
    }
    out.qwenAuthType = obj.qwenAuthType as QwenAuthType;
  }

  return out;
}
