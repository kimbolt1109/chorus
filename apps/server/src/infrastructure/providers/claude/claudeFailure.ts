import { ProviderError, type Failure } from "@chorus/core";

import { usageTime } from "./claudeUsage.js";
import { wireString, type WireObject } from "./claudeWire.js";

const REDACTED = "[redacted]";
const AUTH_HEADER =
  /^([ \t]*(?:authorization|proxy-authorization|x-api-key|cookie|set-cookie)[ \t]*:[ \t]*)[^\r\n]+/gim;
const JSON_FIELD = /("([\w. -]+)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|[-+]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi;
const ASSIGNMENT_KEY = /\b([\w.-]+(?:[ \t]+key)?)[ \t]*=[ \t]*/gi;
const ASSIGNMENT_VALUE =
  /(?:\[redacted\]|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|(?:Bearer|Basic)[ \t]+[^\s,;"'&}\]]+|[^\s,;"'&}\]]+)/iy;
const CREDENTIAL_WORD =
  /^(?:token|secrets?|passwords?|credentials?|apikeys?|authorization|cookies?)$/;
const BEARER_TOKEN = /\b(Bearer)[ \t]+[\w./~+=-]+/gi;
const KNOWN_TOKEN =
  /\b(?:sk-(?:ant-|proj-|svcacct-)[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi;

function isCredentialKey(key: string): boolean {
  const words = key
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_.-]+/);
  return words.some(
    (word, index) =>
      CREDENTIAL_WORD.test(word) || (word === "api" && /^keys?$/.test(words[index + 1] ?? "")),
  );
}

function redactAssignments(text: string): string {
  let output = "";
  let cursor = 0;
  for (const match of text.matchAll(ASSIGNMENT_KEY)) {
    const index = match.index ?? 0;
    if (index < cursor || !isCredentialKey(match[1] ?? "")) continue;
    ASSIGNMENT_VALUE.lastIndex = index + match[0].length;
    const value = ASSIGNMENT_VALUE.exec(text);
    if (value === null) continue;
    output += text.slice(cursor, value.index) + REDACTED;
    cursor = ASSIGNMENT_VALUE.lastIndex;
  }
  return output + text.slice(cursor);
}

export function redactDiagnostic(text: string): string {
  const headersAndJson = text
    .replace(AUTH_HEADER, "$1" + REDACTED)
    .replace(JSON_FIELD, (entry: string, prefix: string, key: string) =>
      isCredentialKey(key) ? prefix + '"' + REDACTED + '"' : entry,
    );
  return redactAssignments(headersAndJson)
    .replace(BEARER_TOKEN, "$1 " + REDACTED)
    .replace(KNOWN_TOKEN, REDACTED);
}

export function claudeFailure(
  kind: Failure["class"],
  message: string,
  options: { code?: string; retryable?: boolean; resetsAt?: string; outage?: boolean } = {},
): Failure {
  return {
    class: kind,
    message: redactDiagnostic(message).slice(0, 4096),
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: options.code.slice(0, 128) }),
    ...(options.resetsAt === undefined ? {} : { resetsAt: options.resetsAt }),
    ...(options.outage === true ? { outage: true } : {}),
  };
}

/** The API's own errors and its "overloaded". */
const OUTAGE_STATUSES: ReadonlySet<unknown> = new Set([500, 502, 503, 504, 529]);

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
  const outage = OUTAGE_STATUSES.has(status);
  return claudeFailure("provider_error", message, { code, retryable: outage, outage });
}
