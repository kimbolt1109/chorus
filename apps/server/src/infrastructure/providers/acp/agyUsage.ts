import { ProviderError, type Failure, type QuotaWindow, type UsageSnapshot } from "@chorus/core";
import { z } from "zod";

import { failureText } from "@/infrastructure/providers/acp/redact.js";

const BucketSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  window: z.string().optional(),
  disabled: z.boolean().optional(),
  remaining_fraction: z.number(),
  reset_time: z.string().optional(),
});

const UsageSchema = z.looseObject({
  command: z.looseObject({
    data: z.looseObject({
      groups: z.array(z.looseObject({ name: z.string(), buckets: z.array(z.unknown()) })),
    }),
  }),
});

const NOT_STARTED_YEAR = 1971;
const QUOTA_TEXT = /Individual quota reached/;
const RESOURCE_EXHAUSTED = /\bRESOURCE_EXHAUSTED\b/i;
const RESETS_IN = /Resets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|ms|h|m|s))+)/i;
const DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|ms|h|m|s)/gi;
const IN_BAND_REPLY_MAX = 600;
const MS_PER_UNIT: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
};
const WINDOW_LABEL: Record<string, string> = { weekly: "weekly limit", "5h": "5-hour limit" };
const WINDOW_MINUTES: Record<string, number> = { weekly: 10_080, "5h": 300 };

/** Parses the output of `agy usage --json` into one window per enabled bucket. */
export function parseAgyUsage(stdout: string, profileId: string, readAt: string): UsageSnapshot {
  const parsed = UsageSchema.safeParse(parseJson(stdout));
  if (!parsed.success) {
    throw new ProviderError({
      class: "provider_error",
      message: "agy usage --json returned an unexpected shape",
      retryable: false,
    });
  }
  const windows: QuotaWindow[] = [];
  for (const group of parsed.data.command.data.groups) {
    for (const raw of group.buckets) {
      const bucket = BucketSchema.safeParse(raw);
      if (!bucket.success || bucket.data.disabled === true) continue;
      windows.push(windowFor(group.name, bucket.data));
    }
  }
  return { profileId, windows, readAt, source: "cli-call" };
}

/** Which quota pool a model draws from: Gemini models and the Claude/GPT models share separately. */
export function agyPoolForModel(model: string | null): string | null {
  if (model === null) return null;
  if (model.startsWith("gemini-")) return "gemini";
  if (model.startsWith("claude-") || model.startsWith("gpt-")) return "3p";
  return null;
}

/**
 * Spots the in-band quota failure agy reports as a chat message with `end_turn` (research
 * section 11.2). Only short replies from turns without tool calls qualify, so an assistant
 * that merely discusses quotas is not mistaken for one.
 */
export function classifyAgyReply(reply: {
  text: string;
  stopReason: string;
  toolCallCount: number;
  model: string | null;
  now: string;
}): { failure: Failure; window?: QuotaWindow } | null {
  const text = reply.text.trim();
  if (reply.stopReason === "refusal") {
    return quotaFailure("agy refused the request because the account quota is exhausted.", reply);
  }
  if (RESOURCE_EXHAUSTED.test(reply.stopReason)) {
    return quotaFailure(failureText(`agy stopped the turn with "${reply.stopReason}".`), reply);
  }
  if (reply.toolCallCount > 0 || text.length === 0 || text.length > IN_BAND_REPLY_MAX) return null;
  if (!QUOTA_TEXT.test(text)) return null;
  return quotaFailure(failureText(text), reply);
}

/** Parses a Go duration such as `68h37m54s` into milliseconds; null when it is not one. */
export function parseGoDuration(text: string): number | null {
  let total = 0;
  let matched = 0;
  for (const part of text.matchAll(DURATION_PART)) {
    const unit = MS_PER_UNIT[(part[2] ?? "").toLowerCase()];
    if (unit === undefined) return null;
    total += Number(part[1]) * unit;
    matched += part[0].length;
  }
  return matched === text.length && matched > 0 ? Math.round(total) : null;
}

function quotaFailure(
  message: string,
  reply: { text: string; model: string | null; now: string },
): { failure: Failure; window?: QuotaWindow } {
  const failure: Failure = { class: "usage_limit", message, retryable: true };
  const duration = RESETS_IN.exec(reply.text)?.[1];
  const waitMs = duration === undefined ? null : parseGoDuration(duration);
  const nowMs = Date.parse(reply.now);
  if (waitMs !== null && !Number.isNaN(nowMs)) {
    failure.resetsAt = new Date(nowMs + waitMs).toISOString();
  }
  const pool = agyPoolForModel(reply.model);
  const window: QuotaWindow = {
    id: `${pool ?? "agy"}-reported`,
    label: "Individual quota",
    usedPercent: 100,
    resetsAt: failure.resetsAt ?? null,
    pool,
  };
  return { failure, window };
}

function windowFor(group: string, bucket: z.infer<typeof BucketSchema>): QuotaWindow {
  const usedPercent = Math.min(100, Math.max(0, 100 * (1 - bucket.remaining_fraction)));
  const minutes = WINDOW_MINUTES[bucket.window ?? ""];
  return {
    id: bucket.id,
    label: `${group} ${WINDOW_LABEL[bucket.window ?? ""] ?? bucket.name ?? bucket.id}`,
    usedPercent: Math.round(usedPercent * 100) / 100,
    resetsAt: resetTime(bucket.reset_time),
    pool: bucket.id.includes("-") ? (bucket.id.split("-")[0] ?? null) : null,
    ...(minutes === undefined ? {} : { minutes }),
  };
}

/** A reset time in 1970 means the window has not started. */
function resetTime(value: string | undefined): string | null {
  if (value === undefined) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time) || new Date(time).getUTCFullYear() < NOT_STARTED_YEAR) return null;
  return new Date(time).toISOString();
}

function parseJson(stdout: string): unknown {
  const start = stdout.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    return null;
  }
}
