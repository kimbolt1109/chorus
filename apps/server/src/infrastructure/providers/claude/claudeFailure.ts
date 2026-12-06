import { ProviderError, type Failure } from "@chorus/core";

import { usageTime } from "./claudeUsage.js";
import { wireString, type WireObject } from "./claudeWire.js";

const REDACTED = "[redacted]";
const AUTH_HEADER =
  /^([ \t]*(?:authorization|proxy-authorization|x-api-key|cookie|set-cookie)[ \t]*:[ \t]*)[^\r\n]+/gim;
const JSON_SECRET =
  /("(?:[\w-]*(?:token|secret|password|credential|api[_ -]?key)s?|authorization|proxy-authorization|cookie|set-cookie)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|[-+]?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi;
const SECRET_ASSIGNMENT =
  /(\b(?:[\w-]*(?:token|secret|password|credential|api[_ -]?key)s?|authorization|proxy-authorization|cookie|set-cookie)\b[ \t]*=[ \t]*)(?:\[redacted\]|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|(?:Bearer|Basic)[ \t]+[^\s,;"'&}\]]+|[^\s,;"'&}\]]+)/gi;
const BEARER_TOKEN = /\b(Bearer)[ \t]+[\w./~+=-]+/gi;
const KNOWN_TOKEN =
  /\b(?:sk-(?:ant-|proj-|svcacct-)[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi;

export function redactDiagnostic(text: string): string {
  return text
    .replace(AUTH_HEADER, "$1" + REDACTED)
    .replace(JSON_SECRET, '$1"' + REDACTED + '"')
    .replace(SECRET_ASSIGNMENT, "$1" + REDACTED)
    .replace(BEARER_TOKEN, "$1 " + REDACTED)
    .replace(KNOWN_TOKEN, REDACTED);
}

export function claudeFailure(
  kind: Failure["class"],
  message: string,
  options: { code?: string; retryable?: boolean; resetsAt?: string } = {},
): Failure {
  return {
    class: kind,
    message: redactDiagnostic(message).slice(0, 4096),
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: options.code.slice(0, 128) }),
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
