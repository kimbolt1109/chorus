import { stripVTControlCharacters } from "node:util";

import { ProviderError, type Failure } from "@chorus/core";
import { z } from "zod";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

const sensitiveKey =
  /token|secret|password|passphrase|authorization|cookie|api[_-]?key|credential/i;
const fieldOrFlag = /(?<![\w.-])(?:([\w.-]+)["']?[ \t]*[:=][ \t]*|(--[\w-]+)[ \t]+)/g;
const fieldValue =
  /"(?:\\.|[^"\\\r\n])*(?:"|(?=$))|'(?:\\.|[^'\\\r\n])*(?:'|(?=$))|(?:bearer|basic)[ \t]+[^\s,;"']+|[^\s,;&}"']+/imy;
const headerValue = /[^\r\n]+/y;

export function redactText(text: string): string {
  const clean = stripVTControlCharacters(text);
  const parts: string[] = [];
  let cursor = 0;
  for (const match of clean.matchAll(fieldOrFlag)) {
    const key = match[1] ?? match[2] ?? "";
    if (match.index < cursor || !sensitiveKey.test(key)) continue;
    const valueStart = match.index + match[0].length;
    const valuePattern = /^(?:set-)?cookie[ \t]*:/i.test(match[0]) ? headerValue : fieldValue;
    valuePattern.lastIndex = valueStart;
    const value = valuePattern.exec(clean)?.[0];
    if (value === undefined) continue;
    const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
    parts.push(clean.slice(cursor, valueStart), `${quote}[redacted]${quote}`);
    cursor = valueStart + value.length;
  }
  parts.push(clean.slice(cursor));
  return parts
    .join("")
    .replaceAll(/\b(?:bearer|basic)[ \t]+[A-Za-z0-9+/_.=-]+/gi, "[redacted]")
    .replaceAll(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]*)\b/g,
      "[redacted]",
    );
}

// TurnError and JsonRpcError.data are open to additional fields in future protocol versions.
const errorFields = z.object({
  message: z.string().optional(),
  codexErrorInfo: z.unknown().optional(),
  resetsAt: z.unknown().optional(),
});
const errorInfoFields = z.record(z.string(), z.unknown());
const httpDetails = z.object({ httpStatusCode: z.number() });
const CODE = /^[a-zA-Z][a-zA-Z0-9]{0,127}$/;

/** Codex could not reach the model, or the server could not answer. */
const OUTAGE_CODES: ReadonlySet<string> = new Set([
  "serverOverloaded",
  "internalServerError",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

/** What Codex 0.180 says when the connection is refused or cut; it names no kind for that. */
const LOST_CONNECTION = /^stream disconnected before completion\b/;

/** A kind of error is a plain name, or an object with the name as its only key. */
function readErrorInfo(info: unknown): { code?: string; httpStatus?: number } {
  if (typeof info === "string") return CODE.test(info) ? { code: info } : {};
  const entries = Object.entries(errorInfoFields.safeParse(info).data ?? {});
  const [name, details] = entries[0] ?? [];
  return {
    ...(entries.length === 1 && name !== undefined && CODE.test(name) ? { code: name } : {}),
    httpStatus: httpDetails.safeParse(details).data?.httpStatusCode,
  };
}

export function codexFailure(error: unknown, quotaReset?: string): Failure {
  if (error instanceof ProviderError) {
    return { ...error.failure, message: redactText(error.failure.message).slice(0, 4096) };
  }
  const details = errorFields.safeParse(error instanceof JsonRpcError ? error.data : error);
  const { code, httpStatus } = readErrorInfo(details.data?.codexErrorInfo);
  const rawMessage = error instanceof Error ? error.message : details.data?.message;
  const message = redactText(rawMessage ?? "Codex reported a failure").slice(0, 4096);
  if (
    code === "usageLimitExceeded" ||
    code === "rateLimitExceeded" ||
    httpStatus === 429 ||
    /usage limit|rate limit|\b429\b/i.test(message) ||
    (error instanceof JsonRpcError && error.code === 429)
  ) {
    const resetsAt = quotaReset ?? resetTime(details.data?.resetsAt);
    return { class: "usage_limit", message, code, retryable: true, resetsAt };
  }
  if (/no rollout found/i.test(message)) {
    // The code every adapter uses for a session that cannot be resumed.
    const lost = "resume_target_not_found";
    return { class: "validation_error", message, code: lost, retryable: false };
  }
  if (/thread not found|thread not loaded/i.test(message) || code === "badRequest") {
    return { class: "validation_error", message, code, retryable: false };
  }
  if (
    code === "unauthorized" ||
    /not (?:logged|signed) in|unauthorized|authentication required/i.test(message)
  ) {
    return { class: "auth", message, code, retryable: false };
  }
  if (code === "sandboxError" || code === "tooManyDenials") {
    return { class: "permission_error", message, code, retryable: false };
  }
  const refused = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500;
  const lost = code === "other" && LOST_CONNECTION.test(message);
  const outage = lost || (OUTAGE_CODES.has(code ?? "") && !refused);
  return {
    class: "provider_error",
    message,
    code,
    retryable: outage,
    ...(outage ? { outage } : {}),
  };
}

export function resetTime(value: unknown): string | undefined {
  const millis =
    typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(millis) && Math.abs(millis) <= 8.64e15
    ? new Date(millis).toISOString()
    : undefined;
}
