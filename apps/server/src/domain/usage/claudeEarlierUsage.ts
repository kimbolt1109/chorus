import type { UsageSummaryRange } from "@chorus/core";

import type { ClaudeLifetime, ClaudeLifetimeKinds } from "@/domain/usage/claudeLifetime.js";
import { formatCompactCount } from "@/domain/usage/compactCount.js";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** What the stored Claude Code rows already add up to, per model. */
export type SeenCounts = Map<string, ClaudeLifetimeKinds>;

export function addSeenCounts(seen: SeenCounts, model: string, counts: ClaudeLifetimeKinds): void {
  const known = seen.get(model);
  if (known === undefined) {
    seen.set(model, { ...counts });
    return;
  }
  known.input += counts.input;
  known.output += counts.output;
  known.cacheRead += counts.cacheRead;
  known.cacheWrite += counts.cacheWrite;
}

/** Tokens known only by kind and model, with no date. */
export interface EarlierLump {
  model: string;
  counts: ClaudeLifetimeKinds;
}

/** One day known only as a total, split by model. */
export interface EarlierDay {
  date: string;
  total: number;
  byModel: ReadonlyArray<{ model: string; tokens: number }>;
}

/** Claude Code history that Uriel holds no rows for, taken from Claude Code's own totals. */
export interface EarlierClaudeUsage {
  /** Range "all" only: what the totals hold beyond the stored rows, by kind. */
  lump: readonly EarlierLump[];
  /** Days before the oldest stored row, known as totals only. */
  days: readonly EarlierDay[];
  /**
   * Whether the days are added to the totals too. In range "all" they are only drawn, because
   * their tokens already sit inside the lump; in a window there is no lump, so they are added.
   */
  countDays: boolean;
  /** The first date any of this covers, or null when it is not known. */
  since: string | null;
  /** One plain sentence saying what was added and how little detail it has. */
  note: string;
}

export interface EarlierClaudeInput {
  lifetime: ClaudeLifetime;
  range: UsageSummaryRange;
  /** The first local day inside a windowed range; null for range "all". */
  windowStartDay: string | null;
  /** Today, as the local day the note's dates are read against. */
  today: string;
  /** What the stored rows of the days before `lifetime.computedThrough` add up to. */
  seen: ReadonlyMap<string, ClaudeLifetimeKinds>;
  /** The local day of the oldest stored Claude Code row, or null when there is none. */
  earliestRowDay: string | null;
  /** The local day of an instant. */
  dayOf: (at: Date) => string;
}

/**
 * Works out what Claude Code's own totals add beyond the stored rows. Claude Code adds the
 * transcripts from the day `computedThrough` names onward to its totals; so does this, with the
 * rows Uriel stored for the days before that day taken off first. Nothing is counted twice, even
 * if Claude Code deletes a transcript Uriel has already read.
 */
export function planEarlierClaudeUsage(input: EarlierClaudeInput): EarlierClaudeUsage | null {
  const { lifetime } = input;
  const lump = earlierByKind(lifetime, input.seen);
  const lumpTokens = lump.reduce((sum, piece) => sum + kindsTotal(piece.counts), 0);
  const known = summaryDays(lifetime, input.earliestRowDay);

  if (input.range === "all") {
    if (lumpTokens === 0) return null;
    const since = [
      firstSessionDay(lifetime.firstSessionDate, input.dayOf),
      known[0]?.date ?? null,
      input.earliestRowDay,
    ]
      .filter((date): date is string => date !== null)
      .sort()[0];
    return {
      lump,
      days: known,
      countDays: false,
      since: since ?? null,
      note: noteForAll(lumpTokens, known, input),
    };
  }

  const start = input.windowStartDay ?? "";
  const days = known.filter((day) => day.date >= start);
  const first = days[0];
  const last = days[days.length - 1];
  if (first === undefined || last === undefined) return null;
  return {
    lump: [],
    days,
    countDays: true,
    since: first.date,
    note: noteForWindow(
      days.reduce((sum, day) => sum + day.total, 0),
      first.date,
      last.date,
      input.today,
    ),
  };
}

/** `lifetime - seen`, never below zero, for every model and kind Claude Code reports. */
function earlierByKind(
  lifetime: ClaudeLifetime,
  seen: ReadonlyMap<string, ClaudeLifetimeKinds>,
): EarlierLump[] {
  const lump: EarlierLump[] = [];
  for (const [model, total] of Object.entries(lifetime.byModel)) {
    const stored = seen.get(model);
    const counts: ClaudeLifetimeKinds = {
      input: Math.max(0, total.input - (stored?.input ?? 0)),
      output: Math.max(0, total.output - (stored?.output ?? 0)),
      cacheRead: Math.max(0, total.cacheRead - (stored?.cacheRead ?? 0)),
      cacheWrite: Math.max(0, total.cacheWrite - (stored?.cacheWrite ?? 0)),
    };
    if (kindsTotal(counts) > 0) lump.push({ model, counts });
  }
  return lump.sort((a, b) => compareText(a.model, b.model));
}

/**
 * The days Claude Code reports that no stored row can cover: from the first stored day on, the rows
 * describe the day better, and from `computedThrough` on the stored rows are counted as they are.
 */
function summaryDays(lifetime: ClaudeLifetime, earliestRowDay: string | null): EarlierDay[] {
  const merged = new Map<string, Map<string, number>>();
  for (const day of lifetime.daily) {
    if (day.date >= lifetime.computedThrough) continue;
    if (earliestRowDay !== null && day.date >= earliestRowDay) continue;
    const models = merged.get(day.date) ?? new Map<string, number>();
    for (const [model, tokens] of Object.entries(day.byModel)) {
      if (tokens > 0) models.set(model, (models.get(model) ?? 0) + tokens);
    }
    merged.set(day.date, models);
  }
  return [...merged]
    .map(([date, models]) => {
      const byModel = [...models]
        .map(([model, tokens]) => ({ model, tokens }))
        .sort((a, b) => compareText(a.model, b.model));
      return { date, total: byModel.reduce((sum, entry) => sum + entry.tokens, 0), byModel };
    })
    .filter((day) => day.total > 0)
    .sort((a, b) => compareText(a.date, b.date));
}

function noteForAll(lumpTokens: number, days: readonly EarlierDay[], input: EarlierClaudeInput) {
  const before =
    input.earliestRowDay === null
      ? ""
      : ` from before ${dateText(input.earliestRowDay, input.today)}`;
  const first = days[0];
  const last = days[days.length - 1];
  const daysTokens = days.reduce((sum, day) => sum + day.total, 0);
  let detail = "one lump with no daily detail";
  if (first !== undefined && last !== undefined) {
    const span =
      first.date === last.date
        ? `the daily total for ${dateText(first.date, input.today)}`
        : `daily totals from ${dateText(first.date, input.today)} to ${dateText(last.date, input.today)}`;
    detail = lumpTokens > daysTokens ? `${span} and one lump before that` : span;
  }
  return `Includes ${formatCompactCount(lumpTokens)} tokens${before} that Claude Code has since deleted, taken from its own totals: ${detail}, with no per-message detail.`;
}

function noteForWindow(tokens: number, first: string, last: string, today: string): string {
  const span =
    first === last
      ? `from ${dateText(first, today)}`
      : `from ${dateText(first, today)} to ${dateText(last, today)}`;
  return `Includes ${formatCompactCount(tokens)} tokens ${span} that Claude Code has since deleted, taken from its own daily totals: one total per day, with no input, output or cache split, no per-message detail and no dollar value.`;
}

/** "Nov 11", or "Nov 11, 2025" when the day is not in this year. */
function dateText(date: string, today: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? date.slice(5, 7);
  const text = `${month} ${Number(date.slice(8, 10))}`;
  return date.slice(0, 4) === today.slice(0, 4) ? text : `${text}, ${date.slice(0, 4)}`;
}

function firstSessionDay(iso: string | null, dayOf: (at: Date) => string): string | null {
  if (iso === null) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : dayOf(at);
}

function kindsTotal(counts: ClaudeLifetimeKinds): number {
  return counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
