import type { QuotaWindow, TokenUsage, UsageSnapshot } from "@chorus/core";
import { z } from "zod";

import { resetTime } from "./codexFailure.js";

const rateWindow = z.object({
  usedPercent: z.number().nonnegative().optional(),
  windowDurationMins: z.number().positive().nullish(),
  resetsAt: z.number().nullish(),
});
const rateLimits = z.object({
  limitId: z.string().nullish(),
  primary: rateWindow.nullish(),
  secondary: rateWindow.nullish(),
});
const rateReply = z.object({
  rateLimits: rateLimits.nullish(),
  rateLimitsByLimitId: z.object({ codex: rateLimits.optional() }).nullish(),
});
type RateWindow = z.infer<typeof rateWindow>;
type RateLimits = z.infer<typeof rateLimits>;

export function mergeRateLimits(raw: unknown, previous?: RateLimits): RateLimits | undefined {
  const { data } = rateReply.safeParse(raw);
  const main = data?.rateLimits;
  const next =
    main != null && (main.limitId == null || main.limitId === "codex")
      ? main
      : data?.rateLimitsByLimitId?.codex;
  if (next == null || (next.primary === undefined && next.secondary === undefined))
    return undefined;
  return {
    limitId: "codex",
    primary: mergeWindow(previous?.primary, next.primary),
    secondary: mergeWindow(previous?.secondary, next.secondary),
  };
}

function mergeWindow(previous: RateWindow | null | undefined, next: RateWindow | null | undefined) {
  if (next === undefined) return previous;
  return next === null ? null : { ...previous, ...next };
}

export function quotaSnapshot(
  limits: RateLimits,
  profileId: string,
  readAt: string,
  source: UsageSnapshot["source"],
): UsageSnapshot | null {
  const windows: QuotaWindow[] = [];
  for (const [window, id, defaultDuration, defaultLabel] of [
    [limits.primary, "five_hour", 300, "5-hour"],
    [limits.secondary, "weekly", 10080, "Weekly"],
  ] as const) {
    if (window?.usedPercent === undefined) continue;
    const duration = window.windowDurationMins ?? defaultDuration;
    windows.push({
      id,
      label: duration === defaultDuration ? defaultLabel : `${duration}-minute`,
      usedPercent: Math.min(window.usedPercent, 100),
      resetsAt: resetTime(window.resetsAt) ?? null,
      pool: null,
      minutes: duration,
    });
  }
  return windows.length === 0 ? null : { profileId, windows, readAt, source };
}

export function exhaustedReset(usage: UsageSnapshot | null): string | undefined {
  return usage?.windows
    .flatMap((window) =>
      window.usedPercent >= 100 && window.resetsAt !== null ? [window.resetsAt] : [],
    )
    .sort()
    .at(-1);
}

const tokenBreakdown = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});
const tokenUsage = z.object({
  total: tokenBreakdown.optional(),
  last: tokenBreakdown,
  modelContextWindow: z.number().int().positive().nullish(),
});

export function turnTokens(raw: unknown, previous?: TokenUsage): TokenUsage | undefined {
  const { data } = tokenUsage.safeParse(raw);
  if (data === undefined) return undefined;
  return {
    inputTokens: (previous?.inputTokens ?? 0) + data.last.inputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + data.last.outputTokens,
    cachedInputTokens:
      data.last.cachedInputTokens === undefined && previous?.cachedInputTokens === undefined
        ? undefined
        : (previous?.cachedInputTokens ?? 0) + (data.last.cachedInputTokens ?? 0),
    contextTokens: data.last.totalTokens,
    contextWindow: data.modelContextWindow ?? previous?.contextWindow,
  };
}
