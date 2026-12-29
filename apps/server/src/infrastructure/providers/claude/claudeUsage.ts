import type { QuotaWindow, TokenUsage, UsageSnapshot } from "@chorus/core";

import { wireObject, wireObjects, wireString, type WireObject } from "./claudeWire.js";

const WINDOW_LABELS: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "7-day",
  seven_day_opus: "7-day Opus",
  seven_day_sonnet: "7-day Sonnet",
  seven_day_fable: "7-day Fable",
};

const FIVE_HOURS_MINUTES = 300;
const WEEK_MINUTES = 10_080;

/** The model family that a week of its own is for. */
function familyOf(id: string): string | null {
  return /^seven_day_(opus|sonnet|haiku|fable)$/.exec(id)?.[1] ?? null;
}

function minutesOf(id: string): number | undefined {
  if (id === "five_hour") return FIVE_HOURS_MINUTES;
  return id.startsWith("seven_day") ? WEEK_MINUTES : undefined;
}

export function usageTime(value: unknown): string | undefined {
  const ms =
    typeof value === "number" ? value * 1_000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined;
}

function percentage(value: unknown, multiplier: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(100, Math.max(0, value * multiplier)) * 10_000) / 10_000;
}

function window(
  id: string,
  value: unknown,
  multiplier: number,
  pool: string | null = familyOf(id),
): QuotaWindow | undefined {
  const source = wireObject(value);
  const usedPercent = percentage(source?.utilization, multiplier);
  if (usedPercent === undefined || source === undefined) return undefined;
  const minutes = minutesOf(id);
  return {
    id,
    label:
      (Object.hasOwn(WINDOW_LABELS, id) ? WINDOW_LABELS[id] : undefined) ??
      wireString(source.display_name) ??
      id,
    usedPercent,
    resetsAt: usageTime(source.resets_at ?? source.resetsAt) ?? null,
    pool,
    ...(minutes === undefined ? {} : { minutes }),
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
      name,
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

const COUNT_FIELDS = ["input", "output", "cached", "created"] as const;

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

function apiCounts(raw: WireObject): Counts {
  return {
    input: count(raw.input_tokens),
    output: count(raw.output_tokens),
    cached: count(raw.cache_read_input_tokens),
    created: count(raw.cache_creation_input_tokens),
  };
}

export function assistantContextTokens(usage: unknown): number | undefined {
  const raw = wireObject(usage);
  if (raw === undefined) return undefined;
  const { input, cached, created } = apiCounts(raw);
  return input + cached + created;
}

export class ClaudeTokenLedger {
  private readonly cumulative = new Map<string, Counts>();

  read(frame: WireObject, model: string, contextTokens?: number): TokenUsage | undefined {
    const main = wireObject(frame.usage);
    const totals = wireObject(frame.modelUsage);
    const delta = wireObjects(Object.values(wireObject(frame.model_usage_since_last_result) ?? {}));
    const cumulativeDelta = this.readCumulativeDelta(totals);
    const tokens =
      delta.length > 0
        ? this.sumModelDelta(delta)
        : main === undefined
          ? cumulativeDelta
          : apiCounts(main);
    if (tokens === undefined) return undefined;
    const selected =
      wireObject(totals?.[model]) ?? wireObject(totals?.[model.replace(/\[1m\]$/, "")]);
    const context = count(selected?.contextWindow);
    return {
      inputTokens: tokens.input + tokens.created + tokens.cached,
      outputTokens: tokens.output,
      cachedInputTokens: tokens.cached,
      ...(contextTokens === undefined ? {} : { contextTokens }),
      ...(context === 0 ? {} : { contextWindow: context }),
    };
  }

  private readCumulativeDelta(totals: WireObject | undefined): Counts | undefined {
    let used: Counts | undefined;
    for (const [id, value] of Object.entries(totals ?? {})) {
      const total = wireObject(value);
      if (total === undefined) continue;
      const current = modelCounts(total);
      const previous = this.cumulative.get(id);
      this.cumulative.set(id, current);
      used ??= { input: 0, output: 0, cached: 0, created: 0 };
      for (const key of COUNT_FIELDS)
        used[key] += Math.max(0, current[key] - (previous?.[key] ?? 0));
    }
    return used;
  }

  private sumModelDelta(delta: WireObject[]): Counts {
    const used: Counts = { input: 0, output: 0, cached: 0, created: 0 };
    for (const model of delta) {
      const counts = modelCounts(model);
      for (const key of COUNT_FIELDS) used[key] += counts[key];
    }
    return used;
  }
}
