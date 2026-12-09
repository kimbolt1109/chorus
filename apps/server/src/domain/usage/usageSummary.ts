import {
  addUsageAmounts,
  emptyUsageAmounts,
  type ModelPrice,
  type UsageAmounts,
  type UsageDay,
  type UsageModelRow,
  type UsageProjectRow,
  type UsageScanState,
  type UsageSourceId,
  type UsageSourceSummary,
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
import { findModelPrice } from "@/domain/usage/modelPricing.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;
const SOURCE_ORDER: readonly UsageSourceId[] = ["claude_code", "codex", "opencode", "antigravity"];
/** The provider kind whose price table fits each tool. */
const PRICE_KIND: Readonly<Record<UsageSourceId, string>> = {
  claude_code: "claude",
  codex: "codex",
  opencode: "acp",
  antigravity: "acp",
};

export interface UsageSummaryInput {
  range: UsageSummaryRange;
  now: Date;
  /** Every stored row; the function applies the range itself. */
  rows: readonly ExternalUsageRow[];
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

/** Why a tool's coverage reads `daily_summary`: where its totals-only part begins, and what it is. */
interface SummaryCoverage {
  since: string | null;
  note: string;
}

/** One counted step of one tool, with its value already worked out. */
interface Step {
  source: UsageSourceId;
  sessionId: string;
  day: string;
  model: string;
  projectPath: string | null;
  viaChorus: boolean;
  amounts: UsageAmounts;
}

interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

/** Claude Code's own totals, worked into amounts. None of it has a session, project or share. */
interface EarlierAmounts {
  /** By kind, with no date. */
  lump: ReadonlyArray<{ model: string; amounts: UsageAmounts }>;
  /** By day, with a total and nothing else. */
  days: ReadonlyArray<{
    date: string;
    amounts: UsageAmounts;
    models: ReadonlyArray<{ model: string; amounts: UsageAmounts }>;
  }>;
  countDays: boolean;
  since: string | null;
  note: string;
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
  const steps: Step[] = [];

  for (const row of input.rows) {
    const at = new Date(row.at);
    if (Number.isNaN(at.getTime())) continue;
    noteOldest(oldest, row.source, at);
    if (codexThreads !== null && row.source === "codex") {
      const total = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
      seenInCodexSessions.set(row.sessionId, (seenInCodexSessions.get(row.sessionId) ?? 0) + total);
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
      reasoning: row.reasoningTokens,
    };
    steps.push({
      source: row.source,
      sessionId: row.sessionId,
      day: dayOf(at),
      model: row.model,
      projectPath: row.projectPath !== null && row.projectPath !== "" ? row.projectPath : null,
      viaChorus: row.startedByChorus || input.chorusSessionIds[row.source].has(row.sessionId),
      amounts: valueStep(counts, row.model, row.source, row.reportedCostUsd, input, unpriced),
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
    steps.push({
      source: "antigravity",
      sessionId: record.threadId,
      day: dayOf(at),
      model: record.model,
      projectPath: null,
      viaChorus: true,
      amounts: valueStep(counts, record.model, "antigravity", null, input, unpriced),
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
      steps.push({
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

  return assemble(input, steps, oldest, unpriced, dayOf, earlier, summaryCoverage);
}

function assemble(
  input: UsageSummaryInput,
  steps: readonly Step[],
  oldest: ReadonlyMap<UsageSourceId, number>,
  unpriced: ReadonlySet<string>,
  dayOf: (at: Date) => string,
  earlier: EarlierAmounts | null,
  summaryCoverage: Partial<Record<UsageSourceId, SummaryCoverage>>,
): UsageSummary {
  let all = emptyUsageAmounts();
  let allViaChorus = emptyUsageAmounts();
  const sourceAmounts = new Map<UsageSourceId, UsageAmounts>();
  const sourceViaChorus = new Map<UsageSourceId, UsageAmounts>();
  const sessions = new Map<UsageSourceId, Set<string>>();
  const days = new Map<string, Partial<Record<UsageSourceId, UsageAmounts>>>();
  const models = new Map<string, UsageModelRow>();
  const projects = new Map<string, UsageAmounts>();

  for (const step of steps) {
    all = addUsageAmounts(all, step.amounts);
    addTo(sourceAmounts, step.source, step.amounts);
    if (step.viaChorus) {
      allViaChorus = addUsageAmounts(allViaChorus, step.amounts);
      addTo(sourceViaChorus, step.source, step.amounts);
    }

    const sourceSessions = sessions.get(step.source) ?? new Set<string>();
    sourceSessions.add(step.sessionId);
    sessions.set(step.source, sourceSessions);

    const day = days.get(step.day) ?? {};
    day[step.source] = addUsageAmounts(day[step.source] ?? emptyUsageAmounts(), step.amounts);
    days.set(step.day, day);

    addToModel(models, step.source, step.model, step.amounts);

    if (step.projectPath !== null) addTo(projects, step.projectPath, step.amounts);
  }

  // Claude Code's own history belongs to the tool, its models and the totals; it has no session,
  // project or "via Chorus" share, and only its days are drawn on the chart.
  for (const piece of earlier?.lump ?? []) {
    all = addUsageAmounts(all, piece.amounts);
    addTo(sourceAmounts, "claude_code", piece.amounts);
    addToModel(models, "claude_code", piece.model, piece.amounts);
  }
  for (const piece of earlier?.days ?? []) {
    const day = days.get(piece.date) ?? {};
    day.claude_code = addUsageAmounts(day.claude_code ?? emptyUsageAmounts(), piece.amounts);
    days.set(piece.date, day);
    if (earlier?.countDays !== true) continue;
    all = addUsageAmounts(all, piece.amounts);
    addTo(sourceAmounts, "claude_code", piece.amounts);
    for (const entry of piece.models) {
      addToModel(models, "claude_code", entry.model, entry.amounts);
    }
  }

  const bySource: UsageSourceSummary[] = [];
  for (const source of SOURCE_ORDER) {
    const amounts = sourceAmounts.get(source);
    if (amounts === undefined) continue;
    const since = dayOfMs(oldest.get(source), dayOf);
    const totalsOnly = summaryCoverage[source];
    bySource.push({
      source,
      amounts,
      viaChorus: sourceViaChorus.get(source) ?? emptyUsageAmounts(),
      sessions: sessions.get(source)?.size ?? 0,
      coverage:
        source === "antigravity"
          ? // Every Antigravity step came from Chorus, so its share is exact from the first one.
            {
              since,
              lastReadAt: null,
              detail: "chorus_only",
              viaChorusExactSince: since,
              note: null,
            }
          : totalsOnly !== undefined
            ? {
                since: totalsOnly.since ?? since,
                lastReadAt: input.lastReadAt[source] ?? null,
                detail: "daily_summary",
                viaChorusExactSince: input.ledgerSince,
                note: totalsOnly.note,
              }
            : {
                since,
                lastReadAt: input.lastReadAt[source] ?? null,
                detail: "per_message",
                viaChorusExactSince: input.ledgerSince,
                note: null,
              },
    });
  }

  const byDay: UsageDay[] = [...days]
    .sort(([a], [b]) => compareText(a, b))
    .map(([date, bySourceOfDay]) => ({ date, bySource: bySourceOfDay }));

  const byModel = [...models.values()].sort(
    (a, b) =>
      b.amounts.totalTokens - a.amounts.totalTokens ||
      SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) ||
      compareText(a.model, b.model),
  );

  const matchProject = projectMatcher(input.projects);
  const byProject: UsageProjectRow[] = [...projects]
    .map(([path, amounts]) => ({ path, projectId: matchProject(path), amounts }))
    .sort((a, b) => b.amounts.totalTokens - a.amounts.totalTokens || compareText(a.path, b.path));

  let sessionCount = 0;
  for (const set of sessions.values()) sessionCount += set.size;

  return {
    range: input.range,
    generatedAt: input.now.toISOString(),
    totals: { ...all, sessions: sessionCount, activeDays: byDay.length, viaChorus: allViaChorus },
    bySource,
    byDay,
    byModel,
    byProject,
    unpricedModels: [...unpriced].sort(compareText),
    scan: input.scan,
  };
}

/** The amounts of one step. A model with tokens and no value is added to `unpriced`. */
function valueStep(
  counts: TokenCounts,
  model: string,
  source: UsageSourceId,
  reportedCostUsd: number | null,
  input: UsageSummaryInput,
  unpriced: Set<string>,
): UsageAmounts {
  const totalTokens = counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
  let valueUsd: number | null = null;
  if (reportedCostUsd !== null && Number.isFinite(reportedCostUsd) && reportedCostUsd > 0) {
    // OpenCode records a cost of 0 on every message here, so only a positive cost is trusted.
    valueUsd = reportedCostUsd;
  } else {
    const price = findModelPrice(model, PRICE_KIND[source], input.customPrices);
    if (price !== null) {
      valueUsd =
        (counts.input * price.inputPerMillion +
          counts.output * price.outputPerMillion +
          counts.cacheRead * price.cachedInputPerMillion +
          counts.cacheWrite * (price.cacheWritePerMillion ?? price.inputPerMillion)) /
        1_000_000;
    } else if (totalTokens > 0) {
      unpriced.add(model);
    }
  }
  return {
    inputTokens: counts.input,
    outputTokens: counts.output,
    cacheReadTokens: counts.cacheRead,
    cacheWriteTokens: counts.cacheWrite,
    reasoningTokens: counts.reasoning,
    totalTokens,
    valueUsd,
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
      amounts: valueStep({ ...counts, reasoning: 0 }, model, "claude_code", null, input, unpriced),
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

/** The most specific Chorus project whose folder is, or contains, the given path. */
function projectMatcher(
  projects: ReadonlyArray<{ id: string; path: string }>,
): (path: string) => string | null {
  const keyed = projects
    .filter((project) => project.path.trim() !== "")
    .map((project) => ({ id: project.id, key: pathKey(project.path) }))
    .sort((a, b) => b.key.length - a.key.length);
  return (path) => {
    const key = pathKey(path);
    return (
      keyed.find((project) => key === project.key || key.startsWith(`${project.key}/`))?.id ?? null
    );
  };
}

/** A path compared without regard to case, to `/` versus `\`, or to a trailing separator. */
function pathKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isAntigravityRecord(record: UsageRecord): boolean {
  return record.providerKind === "acp" && /agy|antigravity/i.test(record.profileId);
}

function noteOldest(oldest: Map<UsageSourceId, number>, source: UsageSourceId, at: Date): void {
  const time = at.getTime();
  const known = oldest.get(source);
  if (known === undefined || time < known) oldest.set(source, time);
}

function dayOfMs(time: number | undefined, dayOf: (at: Date) => string): string | null {
  return time === undefined ? null : dayOf(new Date(time));
}

function addTo<K>(map: Map<K, UsageAmounts>, key: K, amounts: UsageAmounts): void {
  map.set(key, addUsageAmounts(map.get(key) ?? emptyUsageAmounts(), amounts));
}

function addToModel(
  models: Map<string, UsageModelRow>,
  source: UsageSourceId,
  modelName: string,
  amounts: UsageAmounts,
): void {
  const key = `${source}\u0000${modelName}`;
  const model = models.get(key) ?? { source, model: modelName, amounts: emptyUsageAmounts() };
  model.amounts = addUsageAmounts(model.amounts, amounts);
  models.set(key, model);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The calendar day of an instant in this machine's time zone. */
function localDay(at: Date): string {
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${at.getFullYear()}-${month}-${day}`;
}
