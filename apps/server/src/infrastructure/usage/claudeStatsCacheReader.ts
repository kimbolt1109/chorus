import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type {
  ClaudeLifetime,
  ClaudeLifetimeDay,
  ClaudeLifetimeKinds,
  ClaudeLifetimePort,
} from "@/domain/usage/claudeLifetime.js";

/** The `version` and `dailyModelTokensVersion` of the file layout this reader was checked against. */
const SUPPORTED_VERSION = 5;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A bad or missing count reads as zero: the file is a cache and may be half written or old. */
const count = z.number().finite().nonnegative().transform(Math.round).catch(0);

const ModelUsageSchema = z
  .object({
    inputTokens: count,
    outputTokens: count,
    cacheReadInputTokens: count,
    cacheCreationInputTokens: count,
  })
  .catch({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  });

const DaySchema = z.object({
  date: z.string().regex(DAY_PATTERN),
  tokensByModel: z.record(z.string(), count).catch({}),
});

const StatsCacheSchema = z.object({
  version: z.number(),
  lastComputedDate: z.string().regex(DAY_PATTERN),
  firstSessionDate: z.string().catch(""),
  modelUsage: z.record(z.string(), ModelUsageSchema).catch({}),
  dailyModelTokensVersion: z.number().catch(0),
  dailyModelTokens: z.array(z.unknown()).catch([]),
});

export interface ClaudeStatsCacheReaderOptions {
  /** Claude Code's config folder, normally `~/.claude`. */
  configDir: string;
}

/**
 * Reads the running totals Claude Code keeps in `<configDir>/stats-cache.json`. The file outlives
 * the transcripts Claude Code deletes after about a month. It is only read, never written, and
 * parsed again only when its size or modified time changes.
 */
export class ClaudeStatsCacheReader implements ClaudeLifetimePort {
  private cached: { stamp: string; value: ClaudeLifetime | null } | null = null;

  constructor(private readonly options: ClaudeStatsCacheReaderOptions) {}

  read(): ClaudeLifetime | null {
    const path = join(this.options.configDir, "stats-cache.json");
    try {
      const { mtimeMs, size } = statSync(path);
      const stamp = `${mtimeMs}:${size}`;
      if (this.cached?.stamp === stamp) return this.cached.value;
      const value = parseClaudeStatsCache(readFileSync(path, "utf8"));
      this.cached = { stamp, value };
      return value;
    } catch {
      // Missing, locked or unreadable: Claude Code has nothing to add. A later read tries again.
      this.cached = null;
      return null;
    }
  }
}

/** The totals in the text of a stats cache, or null when it is not JSON or not a layout we know. */
export function parseClaudeStatsCache(text: string): ClaudeLifetime | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = StatsCacheSchema.safeParse(json);
  if (!parsed.success || parsed.data.version !== SUPPORTED_VERSION) return null;
  const file = parsed.data;

  const byModel: Record<string, ClaudeLifetimeKinds> = {};
  for (const [model, usage] of Object.entries(file.modelUsage)) {
    const kinds: ClaudeLifetimeKinds = {
      input: usage.inputTokens,
      output: usage.outputTokens,
      cacheRead: usage.cacheReadInputTokens,
      cacheWrite: usage.cacheCreationInputTokens,
    };
    if (kinds.input + kinds.output + kinds.cacheRead + kinds.cacheWrite > 0) byModel[model] = kinds;
  }

  // Only a layout whose daily totals are known to include cache tokens can stand beside the rows.
  const daily: ClaudeLifetimeDay[] = [];
  if (file.dailyModelTokensVersion === SUPPORTED_VERSION) {
    for (const entry of file.dailyModelTokens) {
      const day = DaySchema.safeParse(entry);
      if (day.success) daily.push({ date: day.data.date, byModel: day.data.tokensByModel });
    }
    daily.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  return {
    computedThrough: file.lastComputedDate,
    byModel,
    daily,
    firstSessionDate: Number.isNaN(Date.parse(file.firstSessionDate))
      ? null
      : file.firstSessionDate,
  };
}
