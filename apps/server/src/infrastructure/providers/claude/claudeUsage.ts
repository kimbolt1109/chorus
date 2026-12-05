import type { QuotaWindow, TokenUsage, UsageSnapshot } from "@chorus/core";

import {
  safeText,
  usageTime,
  wireObject,
  wireObjects,
  wireString,
  type WireObject,
} from "./claudeWire.js";

const WINDOW_LABELS: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "7-day",
  seven_day_opus: "7-day Opus",
  seven_day_sonnet: "7-day Sonnet",
  seven_day_fable: "7-day Fable",
};

function percentage(value: unknown, multiplier: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(100, Math.max(0, value * multiplier)) * 10_000) / 10_000;
}

function window(
  id: string,
  value: unknown,
  multiplier: number,
  pool: string | null = null,
): QuotaWindow | undefined {
  const source = wireObject(value);
  const usedPercent = percentage(source?.utilization, multiplier);
  if (usedPercent === undefined || source === undefined) return undefined;
  return {
    id: safeText(id),
    label:
      (Object.hasOwn(WINDOW_LABELS, id) ? WINDOW_LABELS[id] : undefined) ??
      safeText(wireString(source.display_name) ?? id),
    usedPercent,
    resetsAt: usageTime(source.resets_at ?? source.resetsAt) ?? null,
    pool: pool === null ? null : safeText(pool),
  };
}

export function cliQuota(
  profileId: string,
  readAt: string,
  response: unknown,
): UsageSnapshot | null {
  const raw = wireObject(response);
  const limits = wireObject(raw?.rate_limits);
  if (limits === undefined || raw?.rate_limits_available === false) return null;
  const windows = new Map<string, QuotaWindow>();
  for (const [id, data] of Object.entries(limits)) {
    if (id === "extra_usage") continue;
    const entry = window(id, data, 1);
    if (entry !== undefined) windows.set(id, entry);
  }
  for (const model of wireObjects(limits.model_scoped)) {
    const name = wireString(model.display_name);
    if (name === undefined) continue;
    const id = "seven_day_" + name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const entry = window(id, model, 1, name);
    if (entry !== undefined && !windows.has(id)) windows.set(id, entry);
  }
  for (const limit of wireObjects(limits.limits)) {
    const kind = wireString(limit.kind);
    const model = wireObject(wireObject(limit.scope)?.model);
    const name = wireString(model?.display_name) ?? wireString(model?.id);
    const scoped = name === undefined ? undefined : name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const id =
      kind === "session"
        ? "five_hour"
        : kind === "weekly_all"
          ? "seven_day"
          : kind === "weekly_scoped" && scoped !== undefined
            ? "seven_day_" + scoped
            : undefined;
    if (id === undefined || windows.has(id)) continue;
    const entry = window(
      id,
      { utilization: limit.percent, resets_at: limit.resets_at, display_name: name },
      1,
      name ?? null,
    );
    if (entry !== undefined) windows.set(id, entry);
  }
  return windows.size === 0
    ? null
    : { profileId, readAt, source: "cli-call", windows: [...windows.values()] };
}

export function liveQuota(profileId: string, readAt: string, value: unknown): UsageSnapshot | null {
  const raw = wireObject(value);
  if (raw === undefined) return null;
  const windows = new Map<string, QuotaWindow>();
  const primaryId = wireString(raw.rateLimitType);
  if (primaryId !== undefined) {
    const primary = window(primaryId, raw, 100);
    if (primary !== undefined) windows.set(primaryId, primary);
  }
  for (const [id, data] of Object.entries(wireObject(raw.unifiedWindows) ?? {})) {
    const entry = window(id, data, 100);
    if (entry !== undefined) windows.set(id, entry);
  }
  return windows.size === 0
    ? null
    : { profileId, readAt, source: "live-event", windows: [...windows.values()] };
}

interface Counts {
  input: number;
  output: number;
  cached: number;
  created: number;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function modelCounts(raw: WireObject): Counts {
  return {
    input: count(raw.inputTokens),
    output: count(raw.outputTokens),
    cached: count(raw.cacheReadInputTokens),
    created: count(raw.cacheCreationInputTokens),
  };
}

export class ClaudeTokenLedger {
  private readonly cumulative = new Map<string, Counts>();

  read(frame: WireObject, model: string): TokenUsage | undefined {
    const main = wireObject(frame.usage);
    const totals = wireObject(frame.modelUsage);
    const delta = wireObject(frame.model_usage_since_last_result);
    const ids = new Set([...Object.keys(totals ?? {}), ...Object.keys(delta ?? {})]);
    if (main === undefined && ids.size === 0) return undefined;

    const used: Counts = { input: 0, output: 0, cached: 0, created: 0 };
    for (const id of ids) {
      const total = wireObject(totals?.[id]);
      const current = modelCounts(total ?? {});
      const previous = this.cumulative.get(id);
      const reportedDelta = wireObject(delta?.[id]);
      if (total !== undefined) this.cumulative.set(id, current);
      const change = reportedDelta !== undefined ? modelCounts(reportedDelta) : current;
      for (const key of ["input", "output", "cached", "created"] as const) {
        used[key] += Math.max(
          0,
          change[key] - (reportedDelta === undefined ? (previous?.[key] ?? 0) : 0),
        );
      }
    }

    const root = {
      input: count(main?.input_tokens),
      output: count(main?.output_tokens),
      cached: count(main?.cache_read_input_tokens),
      created: count(main?.cache_creation_input_tokens),
    };
    const tokens = ids.size === 0 ? root : used;
    const selected =
      wireObject(totals?.[model]) ?? wireObject(totals?.[model.replace(/\[1m\]$/, "")]);
    const context = count(selected?.contextWindow);
    return {
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cachedInputTokens: tokens.cached,
      ...(main === undefined ? {} : { contextTokens: root.input + root.cached + root.created }),
      ...(context === 0 ? {} : { contextWindow: context }),
    };
  }
}
