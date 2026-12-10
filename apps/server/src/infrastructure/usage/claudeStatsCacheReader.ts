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
  /** Missing, negative or not a number is null: a session count of 0 would be a claim. */
  totalSessions: z.number().finite().nonnegative().transform(Math.round).nullable().catch(null),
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
 *
 * A read that fails after an earlier good read (the file locked or half written while Claude Code
 * saves it) returns that last good read, so the older history never drops out of the totals for a
 * moment. Null means there has been no good read, the file is gone, or it is not a layout read.
 */
export class ClaudeStatsCacheReader implements ClaudeLifetimePort {
  private cached: { stamp: string; value: ClaudeLifetime | null } | null = null;

  constructor(private readonly options: ClaudeStatsCacheReaderOptions) {}

  read(): ClaudeLifetime | null {
    const path = join(this.options.configDir, "stats-cache.json");
    let stamp: string;
    try {
      const { mtimeMs, size } = statSync(path);
      stamp = `${mtimeMs}:${size}`;
    } catch (error: unknown) {
      return isMissing(error) ? this.gone() : this.lastGood();
    }
    if (this.cached?.stamp === stamp) return this.cached.value;
    try {
      const value = readClaudeStatsLayout(JSON.parse(readFileSync(path, "utf8")));
      this.cached = { stamp, value };
      return value;
    } catch (error: unknown) {
      // Not JSON (half written), locked or unreadable this time; a file that is gone is not a lock.
      // The old stamp stays, so the next read tries again.
      return isMissing(error) ? this.gone() : this.lastGood();
    }
  }

  /** The file is not there: nothing is held for it, and a file that comes back is read afresh. */
  private gone(): null {
    this.cached = null;
    return null;
  }

  private lastGood(): ClaudeLifetime | null {
    return this.cached?.value ?? null;
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The totals in the text of a stats cache, or null when it is not JSON or not a layout we know. */
export function parseClaudeStatsCache(text: string): ClaudeLifetime | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  return readClaudeStatsLayout(json);
}

/** The totals in a parsed stats cache, or null when it is not a layout we know. */
function readClaudeStatsLayout(json: unknown): ClaudeLifetime | null {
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
    totalSessions: file.totalSessions,
  };
}
