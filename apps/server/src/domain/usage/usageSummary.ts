import {
  emptyUsageAmounts,
  type ModelPrice,
  type UsageAmounts,
  type UsageScanState,
  type UsageSourceId,
  type UsageSummary,
  type UsageSummaryRange,
} from "@chorus/core";

import type { UsageRecord } from "@/domain/persistence/store.js";
import {
  addSeenCounts,
  planEarlierClaudeUsage,
  type EarlierClaudeUsage,
  type SeenCounts,
} from "@/domain/usage/claudeEarlierUsage.js";
import type { ClaudeLifetime } from "@/domain/usage/claudeLifetime.js";
import { planCodexExtraUsage } from "@/domain/usage/codexExtraUsage.js";
import type { CodexThread } from "@/domain/usage/codexThreadTotals.js";
import type { ExternalUsageRow, ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import {
  assemble,
  dayOfMs,
  type EarlierAmounts,
  type SummaryCoverage,
  UsageTotals,
} from "@/domain/usage/usageAssembly.js";
import { valueStep, type TokenCounts } from "@/domain/usage/usageStepValue.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;

export interface UsageSummaryInput {
  range: UsageSummaryRange;
  now: Date;
  /** Every stored row, read once; the function applies the range itself. */
  rows: Iterable<ExternalUsageRow>;
  /** Chorus's own records, used only for tools that keep none (Antigravity). */
  chorusRecords: readonly UsageRecord[];
  /** Native session ids of sessions Chorus started, per tool. */
  chorusSessionIds: Readonly<Record<ExternalUsageSource, ReadonlySet<string>>>;
  /** Since when `chorusSessionIds` is complete (ISO), or null when it is empty. */
  ledgerSince: string | null;
  customPrices: Record<string, ModelPrice>;
  projects: ReadonlyArray<{ id: string; path: string }>;
  lastReadAt: Readonly<Partial<Record<ExternalUsageSource, string | null>>>;
  scan: UsageScanState;
  /** The local calendar day of an instant, as YYYY-MM-DD. Defaults to the machine's time zone. */
  dayOf?: (at: Date) => string;
  /**
   * Claude Code's own running totals. They add the history of transcripts it has deleted; none
   * (or null) leaves the summary to the stored rows alone.
   */
  lifetime?: ClaudeLifetime | null;
  /**
   * Codex's own per-thread totals. They hold the threads whose rollout files Codex has deleted;
   * none (or null) leaves the summary to the stored rows alone.
   */
  codexThreads?: readonly CodexThread[] | null;
}

export function summarizeUsage(input: UsageSummaryInput): UsageSummary {
  const dayOf = input.dayOf ?? localDay;
  const isInRange = rangeTest(input.range, input.now, dayOf);
  const lifetime = input.lifetime ?? null;
  const unpriced = new Set<string>();
  const oldest = new Map<UsageSourceId, number>();
  const seen: SeenCounts = new Map();
  const codexThreads = input.codexThreads ?? null;
  const seenInCodexSessions = new Map<string, number>();
  const claudeSessionStart = new Map<string, string>();
  const totals = new UsageTotals();

  for (const row of input.rows) {
    const at = new Date(row.at);
    if (Number.isNaN(at.getTime())) continue;
    const used = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    const inherited = row.inheritedTokens ?? 0;
    if (codexThreads !== null && row.source === "codex") {
      const known = seenInCodexSessions.get(row.sessionId) ?? 0;
      seenInCodexSessions.set(row.sessionId, known + used + inherited);
    }
    if (used === 0 && inherited > 0) continue;
    noteOldest(oldest, row.source, at);
    if (row.source === "claude_code" && lifetime !== null && input.range === "all") {
      const day = dayOf(at);
      const known = claudeSessionStart.get(row.sessionId);
      if (known === undefined || day < known) claudeSessionStart.set(row.sessionId, day);
    }
    // Claude Code reads the transcripts again from the day its totals name, so those totals are
    // taken to hold the days before it, whatever the range asked for.
    if (lifetime !== null && row.source === "claude_code" && dayOf(at) < lifetime.computedThrough) {
      addSeenCounts(seen, row.model, {
        input: row.inputTokens,
        output: row.outputTokens,
        cacheRead: row.cacheReadTokens,
        cacheWrite: row.cacheWriteTokens,
      });
    }
    if (!isInRange(at)) continue;
    const counts: TokenCounts = {
      input: row.inputTokens,
      output: row.outputTokens,
      cacheRead: row.cacheReadTokens,
      cacheWrite: row.cacheWriteTokens,
      cacheWrite1h: row.cacheWrite1hTokens ?? 0,
      reasoning: row.reasoningTokens,
    };
    totals.add({
      source: row.source,
      sessionId: row.sessionId,
      day: dayOf(at),
      model: row.model,
      projectPath: row.projectPath !== null && row.projectPath !== "" ? row.projectPath : null,
      viaChorus: row.startedByChorus || input.chorusSessionIds[row.source].has(row.sessionId),
      amounts: valueStep(
        counts,
        row.model,
        row.source,
        row.reportedCostUsd,
        input.customPrices,
        unpriced,
      ),
    });
  }

  for (const record of input.chorusRecords) {
    if (!isAntigravityRecord(record)) continue;
    const at = new Date(record.recordedAt);
    if (Number.isNaN(at.getTime())) continue;
    noteOldest(oldest, "antigravity", at);
    if (!isInRange(at)) continue;
    const counts: TokenCounts = {
      input: Math.max(0, record.inputTokens - record.cachedInputTokens),
      output: record.outputTokens,
      cacheRead: record.cachedInputTokens,
      cacheWrite: 0,
      reasoning: 0,
    };
    totals.add({
      source: "antigravity",
      sessionId: record.threadId,
      day: dayOf(at),
      model: record.model,
      projectPath: null,
      viaChorus: true,
      amounts: valueStep(counts, record.model, "antigravity", null, input.customPrices, unpriced),
    });
  }

  const plan =
    lifetime === null
      ? null
      : planEarlierClaudeUsage({
          lifetime,
          range: input.range,
          windowStartDay: windowStartDay(input.range, input.now, dayOf),
          today: dayOf(input.now),
          seen,
          earliestRowDay: dayOfMs(oldest.get("claude_code"), dayOf),
          dayOf,
        });
  const earlier = plan === null ? null : valueEarlier(plan, input, unpriced);

  // A thread of Codex's own list that the stored rows do not fully cover. Its extra tokens are a
  // total with no split, so they are a step with no kinds and no value; they are not run through
  // `valueStep`, which would offer a price for a model whose tokens a price could not value.
  const summaryCoverage: Partial<Record<UsageSourceId, SummaryCoverage>> = {};
  if (earlier !== null) summaryCoverage.claude_code = { since: earlier.since, note: earlier.note };
  const codexExtra =
    codexThreads === null
      ? null
      : planCodexExtraUsage({
          threads: codexThreads,
          seen: seenInCodexSessions,
          isInRange,
          dayOf,
        });
  if (codexExtra !== null) {
    for (const thread of codexExtra.threads) {
      totals.add({
        source: "codex",
        sessionId: thread.sessionId,
        day: thread.day,
        model: thread.model,
        projectPath: thread.projectPath,
        viaChorus: input.chorusSessionIds.codex.has(thread.sessionId),
        amounts: { ...emptyUsageAmounts(), totalTokens: thread.tokens },
      });
    }
    const rowsSince = dayOfMs(oldest.get("codex"), dayOf);
    summaryCoverage.codex = {
      since: rowsSince !== null && rowsSince < codexExtra.since ? rowsSince : codexExtra.since,
      note: codexExtra.note,
    };
  }

  const summary = assemble(input, totals, oldest, unpriced, dayOf, earlier, summaryCoverage);
  return lifetime !== null && input.range === "all"
    ? withClaudeLifetimeSessions(summary, lifetime, claudeSessionStart)
    : summary;
}

/**
 * Claude Code's session count for the whole history. Its transcripts for the older sessions are
 * deleted, so the stored rows hold fewer sessions than it counted. Its own count covers the days
 * before `computedThrough`; the stored sessions that began on or after that day are added to it.
 * The stored count is never lowered. A range with a start has no such count, so it is not used.
 */
function withClaudeLifetimeSessions(
  summary: UsageSummary,
  lifetime: ClaudeLifetime,
  startDays: ReadonlyMap<string, string>,
): UsageSummary {
  const claude = summary.bySource.find((entry) => entry.source === "claude_code");
  if (lifetime.totalSessions === null || claude === undefined) return summary;
  let afterCache = 0;
  for (const day of startDays.values()) {
    if (day >= lifetime.computedThrough) afterCache += 1;
  }
  const sessions = Math.max(claude.sessions, lifetime.totalSessions + afterCache);
  if (sessions === claude.sessions) return summary;
  return {
    ...summary,
    bySource: summary.bySource.map((entry) =>
      entry.source === "claude_code" ? { ...entry, sessions } : entry,
    ),
    totals: { ...summary.totals, sessions: summary.totals.sessions + sessions - claude.sessions },
  };
}

/**
 * Claude Code's own history, valued. The by-kind lump is priced like any row. A day known only as a
 * total cannot be priced, and a price would not change that, so it adds no unpriced model.
 */
function valueEarlier(
  plan: EarlierClaudeUsage,
  input: UsageSummaryInput,
  unpriced: Set<string>,
): EarlierAmounts {
  const totalOnly = (tokens: number): UsageAmounts => ({
    ...emptyUsageAmounts(),
    totalTokens: tokens,
  });
  return {
    lump: plan.lump.map(({ model, counts }) => ({
      model,
      amounts: valueStep(
        { ...counts, reasoning: 0 },
        model,
        "claude_code",
        null,
        input.customPrices,
        unpriced,
      ),
    })),
    days: plan.days.map((day) => ({
      date: day.date,
      amounts: totalOnly(day.total),
      models: day.byModel.map((entry) => ({
        model: entry.model,
        amounts: totalOnly(entry.tokens),
      })),
    })),
    countDays: plan.countDays,
    since: plan.since,
    note: plan.note,
  };
}

/** The first local day inside the range, or null when the range has no start. */
function windowStartDay(
  range: UsageSummaryRange,
  now: Date,
  dayOf: (at: Date) => string,
): string | null {
  if (range === "all") return null;
  if (range === "today") return dayOf(now);
  return dayOf(new Date(now.getTime() - RANGE_DAYS[range] * DAY_MS));
}

/** Whether an instant is on or after the start of the range. */
function rangeTest(
  range: UsageSummaryRange,
  now: Date,
  dayOf: (at: Date) => string,
): (at: Date) => boolean {
  if (range === "all") return () => true;
  if (range === "today") {
    // YYYY-MM-DD strings sort like the days they name, so "on or after midnight" is a comparison.
    const today = dayOf(now);
    return (at) => dayOf(at) >= today;
  }
  const start = now.getTime() - RANGE_DAYS[range] * DAY_MS;
  return (at) => at.getTime() >= start;
}

function isAntigravityRecord(record: UsageRecord): boolean {
  return record.providerKind === "acp" && /agy|antigravity/i.test(record.profileId);
}

function noteOldest(oldest: Map<UsageSourceId, number>, source: UsageSourceId, at: Date): void {
  const time = at.getTime();
  const known = oldest.get(source);
  if (known === undefined || time < known) oldest.set(source, time);
}

/** The calendar day of an instant in this machine's time zone. */
export function localDay(at: Date): string {
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${at.getFullYear()}-${month}-${day}`;
}
