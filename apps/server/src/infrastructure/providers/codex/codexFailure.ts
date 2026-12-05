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

export function safePreview(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text =
    typeof value === "string"
      ? value
      : JSON.stringify(value, (key, child: unknown) =>
          sensitiveKey.test(key) ? "[redacted]" : child,
        );
  return text === undefined ? undefined : redactText(text).slice(0, 16_384);
}

// TurnError and JsonRpcError.data are open to additional fields in future protocol versions.
const errorFields = z.object({
  message: z.string().optional(),
  codexErrorInfo: z.unknown().optional(),
  resetsAt: z.unknown().optional(),
});
const errorInfoFields = z.record(z.string(), z.unknown());
const rateLimitedHttp = z.object({ httpStatusCode: z.literal(429) });

export function codexFailure(error: unknown, quotaReset?: string): Failure {
  if (error instanceof ProviderError) {
    return { ...error.failure, message: redactText(error.failure.message).slice(0, 4096) };
  }
  const details = errorFields.safeParse(error instanceof JsonRpcError ? error.data : error);
  const info = details.data?.codexErrorInfo;
  const code =
    typeof info === "string" && /^[a-zA-Z][a-zA-Z0-9]{0,127}$/.test(info) ? info : undefined;
  const rawMessage = error instanceof Error ? error.message : details.data?.message;
  const message = redactText(rawMessage ?? "Codex reported a failure").slice(0, 4096);
  const http429 = Object.values(errorInfoFields.safeParse(info).data ?? {}).some(
    (value) => rateLimitedHttp.safeParse(value).success,
  );
  if (
    code === "usageLimitExceeded" ||
    code === "rateLimitExceeded" ||
    http429 ||
    /usage limit|rate limit|\b429\b/i.test(message) ||
    (error instanceof JsonRpcError && error.code === 429)
  ) {
    const resetsAt = quotaReset ?? resetTime(details.data?.resetsAt);
    return { class: "usage_limit", message, code, retryable: true, resetsAt };
  }
  if (
    /no rollout found|thread not found|thread not loaded/i.test(message) ||
    code === "badRequest"
  ) {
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
  return { class: "provider_error", message, code, retryable: code === "serverOverloaded" };
}

export function resetTime(value: unknown): string | undefined {
  const millis =
    typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(millis) && Math.abs(millis) <= 8.64e15
    ? new Date(millis).toISOString()
    : undefined;
}
