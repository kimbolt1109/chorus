import {
  dotSpriteForProfile,
  type DotSpriteId,
  type ModelPrice,
  type ProviderEntry,
  type QuotaWindow,
  type UsageAmounts,
  type UsageDay,
  type UsageModelRow,
  type UsageProjectRow,
  type UsageSourceId,
  type UsageSourceSummary,
  type UsageSummary,
  type UsageSummaryRange,
} from "@chorus/core";

import { quotaReset } from "@/features/shell/activityTime";

export const USAGE_RANGES: readonly { range: UsageSummaryRange; label: string; period: string }[] =
  [
    { range: "today", label: "Today", period: "today" },
    { range: "7d", label: "7 days", period: "last 7 days" },
    { range: "30d", label: "30 days", period: "last 30 days" },
    { range: "90d", label: "90 days", period: "last 90 days" },
    { range: "all", label: "All", period: "all time" },
  ];

export function periodLabel(range: UsageSummaryRange): string {
  return USAGE_RANGES.find((entry) => entry.range === range)?.period ?? "";
}

export interface SourceMeta {
  label: string;
  sprite: DotSpriteId;
  /** The solid voice colour from the tokens, for chart segments and legend dots. */
  solidVar: string;
}

export const SOURCE_META: Readonly<Record<UsageSourceId, SourceMeta>> = {
  claude_code: { label: "Claude Code", sprite: "claude", solidVar: "--voice-claude-solid" },
  codex: { label: "Codex", sprite: "codex", solidVar: "--voice-codex-solid" },
  opencode: { label: "OpenCode", sprite: "opencode", solidVar: "--voice-opencode-solid" },
  antigravity: { label: "Antigravity", sprite: "agy", solidVar: "--voice-antigravity-solid" },
};

/** Tools in the order the page lists them when their tokens tie. */
export const SOURCE_ORDER: readonly UsageSourceId[] = [
  "claude_code",
  "codex",
  "opencode",
  "antigravity",
];

/** A limit at or above this share of its window is drawn as a warning. */
export const LIMIT_WARN_PERCENT = 80;

const COUNT_FORMAT = new Intl.NumberFormat("en-US");
const USD_FORMAT = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const WEEKDAY_FORMAT = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const MONTH_DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Whole numbers with thousands commas: "412,600,000". */
export function formatCount(value: number): string {
  return COUNT_FORMAT.format(value);
}

const COMPACT_UNITS: readonly (readonly [size: number, suffix: string])[] = [
  [1_000_000_000, "b"],
  [1_000_000, "m"],
  [1_000, "k"],
];

/** A count with three significant digits: 117_030_774 is "117m", 5_804_475_601 is "5.80b". */
export function formatCompact(count: number): string {
  const whole = Math.max(0, Math.round(count));
  for (const [index, [size, suffix]] of COMPACT_UNITS.entries()) {
    if (whole < size) continue;
    const text = (whole / size).toPrecision(3);
    // 999,600,000 reads 1.00e+3 in millions; say 1.00b instead.
    if (Number(text) >= 1000 && index > 0) {
      const [larger, largerSuffix] = COMPACT_UNITS[index - 1] ?? [size, suffix];
      return `${(whole / larger).toPrecision(3)}${largerSuffix}`;
    }
    // The largest unit has nothing to roll into: past 999b write the whole number, not 1.00e+3.
    return text.includes("e") ? `${Math.round(whole / size)}${suffix}` : `${text}${suffix}`;
  }
  return String(whole);
}

/** "$1,284.00", or "<$0.01" for a sliver. Callers hide zero before they get here. */
export function formatUsd(value: number): string {
  if (value > 0 && value < 0.01) return "<$0.01";
  return USD_FORMAT.format(value);
}

export function shareOf(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

export function formatShare(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** A share that would be written "0%": none at all, or too little to reach a whole percent. */
function readsZero(share: number): boolean {
  return Math.round(share * 100) === 0;
}

/** The calendar day a local timestamp falls on, as YYYY-MM-DD. */
export function localDateKey(time: number): string {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** "Thu 3" for a YYYY-MM-DD day. */
export function dayLabel(date: string): string {
  const parsed = new Date(date + "T00:00:00Z");
  return `${WEEKDAY_FORMAT.format(parsed)} ${parsed.getUTCDate()}`;
}

/** "Dec 3" for a YYYY-MM-DD day. */
export function monthDay(date: string): string {
  return MONTH_DAY_FORMAT.format(new Date(date + "T00:00:00Z"));
}

/**
 * Axis labels for the day chart. Up to seven days each get a weekday and day; a longer range
 * labels every few days and always ends on "Today" so the newest day is easy to find.
 */
export function chartLabels(dates: readonly string[], todayKey: string): string[] {
  const step = Math.max(1, Math.ceil(dates.length / 7));
  return dates.map((date, index) => {
    if (date === todayKey) return "Today";
    if (dates.length <= 7) return dayLabel(date);
    if ((dates.length - 1 - index) % step !== 0) return "";
    return monthDay(date);
  });
}

/**
 * Tokens known only as a total, with no split into input, output and cache (an older day of
 * Claude Code, a Codex thread whose records are gone). They carry no dollar value.
 */
export function unsplitTokens(amounts: UsageAmounts): number {
  const split =
    amounts.inputTokens + amounts.outputTokens + amounts.cacheReadTokens + amounts.cacheWriteTokens;
  return Math.max(0, amounts.totalTokens - split);
}

/**
 * The second line under a dollar value that prices only part of its row: "for 117m of 3.17b
 * tokens". Null when no dollar value is shown or every token is split and so priced.
 */
/**
 * The share of input that came from the prompt cache: cache reads over everything that could have
 * been cached. Null when that divisor is zero, which includes a row known only as a total.
 */
export function cachedShare(amounts: UsageAmounts): number | null {
  const divisor = amounts.inputTokens + amounts.cacheReadTokens + amounts.cacheWriteTokens;
  return divisor > 0 ? amounts.cacheReadTokens / divisor : null;
}

/** The cached share as the page words it, hidden when there is none or it would read 0%. */
function cachedText(amounts: UsageAmounts, word: string): string | null {
  const share = cachedShare(amounts);
  if (share === null || readsZero(share)) return null;
  return `${formatShare(share)} ${word}`;
}

export function partialValueNote(amounts: UsageAmounts): string | null {
  if (amounts.valueUsd === null || amounts.valueUsd <= 0) return null;
  const unsplit = unsplitTokens(amounts);
  if (unsplit === 0) return null;
  const priced = formatCompact(amounts.totalTokens - unsplit);
  return `for ${priced} of ${formatCompact(amounts.totalTokens)} tokens`;
}

/** Past this many days the chart uses `chartGap` instead of the stylesheet's wide gap. */
const WEEK_DAYS = 7;

/**
 * The gap between day columns (and between their labels) for a chart of more than a week: 4 px
 * while that leaves room, and a share of the width that shrinks with the day count so the gaps
 * never take more than 30 percent of it, whatever the width or the number of days. Null for a
 * week or less: the stylesheet's gap applies.
 */
export function chartGap(days: number): string | null {
  if (days <= WEEK_DAYS) return null;
  const percent = Math.floor((30 / days) * 1000) / 1000;
  return `min(4px, ${percent}%)`;
}

export interface HeroChip {
  id: string;
  text: string;
  tone: "blue" | "plain";
}

/**
 * The chips under the hero total. Zero parts are left out. Tokens that are only known as a total
 * (an older day of Claude Code, a Codex thread whose records are gone: each taken from the tool's
 * own totals) have no split into the four kinds, so they get a chip of their own and the parts
 * still add up to the hero number.
 */
export function heroChips(summary: UsageSummary): HeroChip[] {
  const { totals } = summary;
  const chips: HeroChip[] = [];
  const via = shareOf(totals.viaChorus.totalTokens, totals.totalTokens);
  if (!readsZero(via)) {
    chips.push({ id: "via", text: `${formatShare(via)} through Uriel`, tone: "blue" });
  }
  if (totals.sessions > 0) {
    const noun = totals.sessions === 1 ? "session" : "sessions";
    chips.push({ id: "sessions", text: `${formatCount(totals.sessions)} ${noun}`, tone: "plain" });
  }
  const parts: [string, string, number][] = [
    ["in", "in", totals.inputTokens],
    ["out", "out", totals.outputTokens],
    ["cache-read", "cache read", totals.cacheReadTokens],
    ["cache-write", "cache write", totals.cacheWriteTokens],
  ];
  for (const [id, label, count] of parts) {
    if (count > 0) chips.push({ id, text: `${label} ${formatCount(count)}`, tone: "plain" });
  }
  const cached = cachedText(totals, "of input cached");
  if (cached !== null) chips.push({ id: "cached", text: cached, tone: "plain" });
  const unsplit = unsplitTokens(totals);
  if (unsplit > 0) {
    chips.push({ id: "unsplit", text: `totals only ${formatCount(unsplit)}`, tone: "plain" });
  }
  return chips;
}

export interface ToolRow {
  source: UsageSourceId;
  label: string;
  sprite: DotSpriteId;
  tokens: string;
  value: string | null;
  /** Under the value: which part of the row's tokens it prices, when it prices only part. */
  valueNote: string | null;
  /** The second line: the share through Uriel, or the coverage note for a tool with no records. */
  sub: string | null;
  /** 0 to 1 for the share bar, or null when the tool has no share to show. */
  share: number | null;
  /** A coverage note shown under the share line. */
  note: string | null;
  totalTokens: number;
}

/** A tool whose own records are read has a share through Uriel; one that keeps none does not. */
export function hasShare(detail: UsageSourceSummary["coverage"]["detail"]): boolean {
  return detail === "per_message" || detail === "daily_summary";
}

/** One row per tool that has tokens or a coverage note, largest first. */
export function toolRows(sources: readonly UsageSourceSummary[]): ToolRow[] {
  return sources
    .filter((entry) => entry.amounts.totalTokens > 0 || entry.coverage.note !== null)
    .map((entry) => {
      const meta = SOURCE_META[entry.source];
      const shows = hasShare(entry.coverage.detail);
      const share = shareOf(entry.viaChorus.totalTokens, entry.amounts.totalTokens);
      // A share that reads 0% is left out like any other zero value; the sessions stay.
      const shown = shows && !readsZero(share);
      const sessions =
        entry.sessions > 0
          ? `${formatCount(entry.sessions)} ${entry.sessions === 1 ? "session" : "sessions"}`
          : null;
      const withShare = `${formatShare(share)} through Uriel`;
      return {
        source: entry.source,
        label: meta.label,
        sprite: meta.sprite,
        tokens: formatCount(entry.amounts.totalTokens),
        value:
          entry.amounts.valueUsd !== null && entry.amounts.valueUsd > 0
            ? formatUsd(entry.amounts.valueUsd)
            : null,
        valueNote: partialValueNote(entry.amounts),
        sub: !shows
          ? entry.coverage.note
          : [
              shown ? withShare : null,
              sessions,
              cachedText(entry.amounts, "cached"),
            ]
              .filter((part) => part !== null)
              .join(" · ") || null,
        share: shown && entry.amounts.totalTokens > 0 ? share : null,
        note: shows ? entry.coverage.note : null,
        totalTokens: entry.amounts.totalTokens,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

export interface LimitChip {
  id: string;
  text: string;
  warn: boolean;
}

/** The limit windows of every provider that drives this tool, as chips. */
export function limitChips(
  providers: readonly ProviderEntry[],
  sprite: DotSpriteId,
  now: number,
): LimitChip[] {
  return providers
    .filter((entry) => dotSpriteForProfile(entry.profile).sprite === sprite)
    .flatMap((entry) =>
      (entry.quota?.windows ?? []).map((quotaWindow) => ({
        id: entry.profile.id + ":" + quotaWindow.id,
        text: limitText(quotaWindow, now),
        warn: quotaWindow.usedPercent >= LIMIT_WARN_PERCENT,
      })),
    );
}

function limitText(quotaWindow: QuotaWindow, now: number): string {
  const reset = quotaReset(quotaWindow.resetsAt, now);
  const head = `${quotaWindow.label} ${Math.round(quotaWindow.usedPercent)}%`;
  return reset ? `${head}, ${reset}` : head;
}

export interface DayColumn {
  date: string;
  title: string;
  segments: { source: UsageSourceId; height: number; solidVar: string }[];
}

/** Stacked daily columns, each segment scaled against the busiest day in the range. */
export function dayColumns(byDay: readonly UsageDay[]): DayColumn[] {
  const totals = byDay.map((day) =>
    SOURCE_ORDER.reduce((sum, source) => sum + (day.bySource[source]?.totalTokens ?? 0), 0),
  );
  const peak = Math.max(0, ...totals);
  return byDay.map((day, index) => {
    const segments = SOURCE_ORDER.flatMap((source) => {
      const tokens = day.bySource[source]?.totalTokens ?? 0;
      if (tokens <= 0 || peak <= 0) return [];
      return [
        {
          source,
          height: Math.round((tokens / peak) * 10_000) / 100,
          solidVar: SOURCE_META[source].solidVar,
        },
      ];
    });
    return {
      date: day.date,
      title: `${day.date}: ${formatCount(totals[index] ?? 0)} tokens`,
      segments,
    };
  });
}

/** The tools that have tokens on any day, in the chart's stacking order. */
export function legendSources(byDay: readonly UsageDay[]): SourceMeta[] {
  return SOURCE_ORDER.filter((source) =>
    byDay.some((day) => (day.bySource[source]?.totalTokens ?? 0) > 0),
  ).map((source) => SOURCE_META[source]);
}

export interface ModelLine {
  key: string;
  model: string;
  tokens: string;
  value: string | null;
  valueNote: string | null;
  unpriced: boolean;
}

/** Models with tokens, largest first. An unpriced model gets the "set a price" action. */
export function modelLines(
  rows: readonly UsageModelRow[],
  unpricedModels: readonly string[],
): ModelLine[] {
  return rows
    .filter((row) => row.amounts.totalTokens > 0)
    .sort((a, b) => b.amounts.totalTokens - a.amounts.totalTokens)
    .map((row) => ({
      key: row.source + ":" + row.model,
      model: row.model,
      tokens: formatCount(row.amounts.totalTokens),
      value:
        row.amounts.valueUsd !== null && row.amounts.valueUsd > 0
          ? formatUsd(row.amounts.valueUsd)
          : null,
      valueNote: partialValueNote(row.amounts),
      unpriced: unpricedModels.includes(row.model),
    }));
}

export interface ProjectLine {
  key: string;
  label: string;
  tokens: string;
  value: string | null;
  valueNote: string | null;
}

/** The last folder name of a recorded path, for a folder that is not a Uriel project. */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Projects with tokens, largest first. A Uriel project shows its own name. */
export function projectLines(
  rows: readonly UsageProjectRow[],
  projects: readonly { id: string; name: string }[],
): ProjectLine[] {
  return rows
    .filter((row) => row.amounts.totalTokens > 0)
    .sort((a, b) => b.amounts.totalTokens - a.amounts.totalTokens)
    .map((row) => {
      const project = projects.find((entry) => entry.id === row.projectId);
      return {
        key: row.path,
        label: project?.name ?? folderName(row.path),
        tokens: formatCount(row.amounts.totalTokens),
        value:
          row.amounts.valueUsd !== null && row.amounts.valueUsd > 0
            ? formatUsd(row.amounts.valueUsd)
            : null,
        valueNote: partialValueNote(row.amounts),
      };
    });
}

const DETAIL_TEXT: Record<UsageSourceSummary["coverage"]["detail"], string> = {
  per_message: "every message it recorded",
  daily_summary: "its own totals for the older days",
  chorus_only: "only turns run through Uriel",
  limits_only: "limits only",
};

/** One line of the "where these numbers come from" list. The note is not here: the tool's row shows it. */
export function coverageLine(entry: UsageSourceSummary): string {
  const { coverage } = entry;
  const since = coverage.since ? `, records since ${monthDay(coverage.since)}` : "";
  return `${SOURCE_META[entry.source].label}: ${DETAIL_TEXT[coverage.detail]}${since}.`;
}

/** "last read 2 minutes ago", from the newest read across the tools. Null when nothing was read. */
export function lastReadText(readAt: string | null, now: number): string | null {
  if (readAt === null) return null;
  const minutes = Math.floor((now - Date.parse(readAt)) / 60_000);
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 1) return "last read just now";
  if (minutes < 60) return `last read ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `last read ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `last read ${days} ${days === 1 ? "day" : "days"} ago`;
}

/** The newest coverage read across the tools, or the last scan when no tool reports one. */
export function newestRead(summary: UsageSummary): string | null {
  const reads = summary.bySource
    .map((entry) => entry.coverage.lastReadAt)
    .filter((value): value is string => value !== null);
  if (reads.length === 0) return summary.scan.lastFinishedAt;
  return reads.reduce((newest, value) => (Date.parse(value) > Date.parse(newest) ? value : newest));
}

/** The price to edit: the saved override when there is one, otherwise a blank table. */
export const EMPTY_PRICE: ModelPrice = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  cachedInputPerMillion: 0,
};

export function priceForModel(
  model: string,
  customPrices: Readonly<Record<string, ModelPrice>>,
): ModelPrice {
  return customPrices[model] ?? EMPTY_PRICE;
}

/** Saves one model's override without dropping the others. */
export function withModelPrice(
  customPrices: Readonly<Record<string, ModelPrice>>,
  model: string,
  price: ModelPrice,
): Record<string, ModelPrice> {
  return { ...customPrices, [model]: price };
}
