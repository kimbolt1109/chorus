import { z } from "zod";

/** How far back a usage summary looks. */
export const UsageSummaryRangeSchema = z.enum(["today", "7d", "30d", "90d", "all"]);
export type UsageSummaryRange = z.infer<typeof UsageSummaryRangeSchema>;

/** A tool whose own records Chorus reads. Antigravity keeps none, so it only has limits. */
export const UsageSourceIdSchema = z.enum(["claude_code", "codex", "opencode", "antigravity"]);
export type UsageSourceId = z.infer<typeof UsageSourceIdSchema>;

const count = z.number().int().nonnegative();

export const UsageAmountsSchema = z.object({
  /** Input tokens that were not served from cache. */
  inputTokens: count,
  /** Output tokens, reasoning included. */
  outputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
  /** The part of `outputTokens` that was reasoning. */
  reasoningTokens: count,
  /** Input, output, cache read and cache write added together. */
  totalTokens: count,
  /** What the same tokens would cost at API prices. Null when nothing in the group has a price. */
  valueUsd: z.number().nonnegative().nullable(),
});
export type UsageAmounts = z.infer<typeof UsageAmountsSchema>;

export const UsageCoverageSchema = z.object({
  /** Date of the oldest record Chorus holds for this tool, or null when it holds none. */
  since: z.string().nullable(),
  lastReadAt: z.string().nullable(),
  /**
   * per_message: read from the tool's own records. daily_summary: only daily totals exist for the
   * older days. chorus_only: the tool keeps no records, so only turns run in Chorus are counted.
   * limits_only: nothing is counted; only limits are known.
   */
  detail: z.enum(["per_message", "daily_summary", "chorus_only", "limits_only"]),
  /** From this date the "via Chorus" share is exact; before it, it can read low. */
  viaChorusExactSince: z.string().nullable(),
  /** One plain sentence for the owner when the numbers may be incomplete. */
  note: z.string().nullable(),
});
export type UsageCoverage = z.infer<typeof UsageCoverageSchema>;

export const UsageSourceSummarySchema = z.object({
  source: UsageSourceIdSchema,
  amounts: UsageAmountsSchema,
  /** The part of `amounts` that ran through Chorus. A share, never an addition. */
  viaChorus: UsageAmountsSchema,
  sessions: count,
  coverage: UsageCoverageSchema,
});
export type UsageSourceSummary = z.infer<typeof UsageSourceSummarySchema>;

export const UsageDaySchema = z.object({
  /** Local calendar day, YYYY-MM-DD. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bySource: z.partialRecord(UsageSourceIdSchema, UsageAmountsSchema),
});
export type UsageDay = z.infer<typeof UsageDaySchema>;

export const UsageModelRowSchema = z.object({
  source: UsageSourceIdSchema,
  model: z.string(),
  amounts: UsageAmountsSchema,
});
export type UsageModelRow = z.infer<typeof UsageModelRowSchema>;

export const UsageProjectRowSchema = z.object({
  /** The working folder the tool recorded. */
  path: z.string(),
  /** The Chorus project whose path matches, if any. */
  projectId: z.string().nullable(),
  amounts: UsageAmountsSchema,
});
export type UsageProjectRow = z.infer<typeof UsageProjectRowSchema>;

export const UsageScanStateSchema = z.object({
  running: z.boolean(),
  lastFinishedAt: z.string().nullable(),
});
export type UsageScanState = z.infer<typeof UsageScanStateSchema>;

export const UsageSummarySchema = z.object({
  range: UsageSummaryRangeSchema,
  generatedAt: z.string(),
  totals: UsageAmountsSchema.extend({
    sessions: count,
    activeDays: count,
    viaChorus: UsageAmountsSchema,
  }),
  bySource: z.array(UsageSourceSummarySchema),
  byDay: z.array(UsageDaySchema),
  byModel: z.array(UsageModelRowSchema),
  byProject: z.array(UsageProjectRowSchema),
  /** Models that have tokens but no price, so their value is missing from the totals. */
  unpricedModels: z.array(z.string()),
  scan: UsageScanStateSchema,
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

export function emptyUsageAmounts(): UsageAmounts {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    valueUsd: null,
  };
}

/** Adds two groups. A missing value stays missing only when both sides lack one. */
export function addUsageAmounts(a: UsageAmounts, b: UsageAmounts): UsageAmounts {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    valueUsd:
      a.valueUsd === null && b.valueUsd === null ? null : (a.valueUsd ?? 0) + (b.valueUsd ?? 0),
  };
}
