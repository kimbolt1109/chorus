import { EffortSchema, ProviderError, type Failure, type ModelInfo } from "@chorus/core";

export type WireObject = Record<string, unknown>;

const REDACTED = "[redacted]";
const SECRET_FIELD = /authorization|cookie|token|secret|password|credential|api[_-]?key/i;
const SECRET_ASSIGNMENT =
  /(["']?\b(?:authorization|proxy-authorization|cookie|set-cookie|[\w-]*(?:tokens?|secrets?|passwords?|credentials?|api[_-]?keys?))\b["']?\s*[:=]\s*)(?:\[redacted\]|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|(?:Bearer|Basic)\s+[^\s,;]+|[^\s,;"'&}\]]+)/gi;
const TOKEN =
  /\b(?:sk-(?:ant-)?[a-z0-9_-]+|gh[pousr]_[a-z0-9_-]+|github_pat_[a-z0-9_-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi;
const AUTH_HEADER =
  /^(\s*(?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*)[^\r\n]+/gim;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w./+=-]+/gi;

export function wireObject(value: unknown): WireObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as WireObject;
}

export function wireObjects(value: unknown): WireObject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<WireObject>((entry: unknown) => {
    const object = wireObject(entry);
    return object === undefined ? [] : [object];
  });
}

export function wireString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function parseWireLine(line: string): WireObject | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return wireObject(parsed);
  } catch {
    return undefined;
  }
}

export function safeText(text: string): string {
  return text
    .replace(AUTH_HEADER, "$1" + REDACTED)
    .replace(SECRET_ASSIGNMENT, "$1" + REDACTED)
    .replace(AUTH_SCHEME, "$1 " + REDACTED)
    .replace(TOKEN, REDACTED);
}

export function textPreview(value: unknown): string {
  if (typeof value === "string") return safeText(value);
  const json = JSON.stringify(value, (key: string, entry: unknown): unknown =>
    SECRET_FIELD.test(key) ? REDACTED : entry,
  );
  return safeText(json ?? "");
}

export function usageTime(value: unknown): string | undefined {
  const ms =
    typeof value === "number" ? value * 1_000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined;
}

export function claudeFailure(
  kind: Failure["class"],
  message: string,
  options: { code?: string; retryable?: boolean; resetsAt?: string } = {},
): Failure {
  return {
    class: kind,
    message: safeText(message).slice(0, 4096),
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: safeText(options.code).slice(0, 128) }),
    ...(options.resetsAt === undefined ? {} : { resetsAt: options.resetsAt }),
  };
}

const FAILURE_REASONS = new Set([
  "api_error",
  "blocking_limit",
  "prompt_too_long",
  "budget_exhausted",
  "malformed_tool_use_exhausted",
  "model_error",
  "image_error",
  "turn_setup_failed",
  "rapid_refill_breaker",
  "tool_deferred_unavailable",
  "structured_output_retry_exhausted",
]);

/** A success envelope may still contain an API error. */
export function resultFailure(frame: WireObject, limitReset?: string): Failure | undefined {
  const reason = wireString(frame.terminal_reason);
  const subtype = wireString(frame.subtype);
  const startup = wireString(frame.startup_failure_reason);
  const status = frame.api_error_status;
  const apiError = wireString(frame.api_error);
  if (
    frame.is_error !== true &&
    startup === undefined &&
    !(typeof status === "number" && status >= 400) &&
    !subtype?.startsWith("error_") &&
    !FAILURE_REASONS.has(reason ?? "")
  )
    return undefined;

  const errors = Array.isArray(frame.errors)
    ? frame.errors.filter((error) => typeof error === "string")
    : [];
  const message =
    wireString(frame.result) ?? (errors.join("\n") || "Claude could not complete the turn.");
  if (startup === "resume_target_not_found") {
    return claudeFailure("validation_error", message, { code: startup });
  }
  return classifiedFailure(
    message,
    apiError ?? startup ?? reason,
    status,
    usageTime(frame.resetsAt ?? frame.resets_at) ?? limitReset,
  );
}

export function controlFailure(frame: WireObject): ProviderError {
  return new ProviderError(
    classifiedFailure(
      wireString(frame.error) ?? "Claude rejected the control request.",
      wireString(frame.error_code),
    ),
  );
}

function classifiedFailure(
  message: string,
  code: string | undefined,
  status?: unknown,
  resetsAt?: string,
): Failure {
  if (
    status === 429 ||
    /^(?:rate_limit(?:_error)?|usage_limit)$/.test(code ?? "") ||
    /\b(?:hit|reached|exceeded)\b.{0,45}\b(?:usage |rate )?limit\b/i.test(message)
  ) {
    return claudeFailure("usage_limit", message, {
      code: "usage_limit",
      retryable: true,
      resetsAt:
        resetsAt ??
        usageTime(message.match(/\b\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})\b/)?.[0]),
    });
  }
  if (
    status === 401 ||
    /^(?:no_credential|authentication_failed|authentication_error)$/.test(code ?? "") ||
    /\bnot logged in\b/i.test(message)
  ) {
    return claudeFailure("auth", message, { code: code ?? "authentication_failed" });
  }
  if (status === 404 || code === "model_not_found" || code === "not_found") {
    return claudeFailure("validation_error", message, { code: "model_not_found" });
  }
  if (code === "bypass_not_launched" || status === 403) {
    return claudeFailure("permission_error", message, { code });
  }
  if (code === "invalid_mode") return claudeFailure("validation_error", message, { code });
  return claudeFailure("provider_error", message, { code, retryable: status === 529 });
}

export function readInitialization(value: unknown) {
  const init = wireObject(value);
  const models = wireObjects(init?.models).flatMap((raw) => {
    const id = wireString(raw.value);
    if (id === undefined) return [];
    const efforts = Array.isArray(raw.supportedEffortLevels)
      ? raw.supportedEffortLevels.flatMap((level: unknown) => {
          const effort = EffortSchema.safeParse(level);
          return effort.success ? [effort.data] : [];
        })
      : [];
    const info: ModelInfo = {
      id: safeText(id),
      label: safeText(wireString(raw.displayName) ?? id),
      efforts,
      quotaPool: null,
    };
    return [{ info, resolved: wireString(raw.resolvedModel) }];
  });
  return {
    version: wireString(init?.claude_code_version),
    permissionMode: wireString(init?.current_permission_mode),
    sessionId: wireString(init?.session_id),
    models,
  };
}
