import {
  addUsageAmounts,
  emptyUsageAmounts,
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

import type { ExternalUsageSource } from "@/domain/usage/externalUsage.js";

const SOURCE_ORDER: readonly UsageSourceId[] = ["claude_code", "codex", "opencode", "antigravity"];

/** One counted step of one tool, with its value already worked out. */
export interface Step {
  source: UsageSourceId;
  sessionId: string;
  day: string;
  model: string;
  projectPath: string | null;
  viaChorus: boolean;
  amounts: UsageAmounts;
}

/** Claude Code's own totals, worked into amounts. None of it has a session, project or share. */
export interface EarlierAmounts {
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

/** Why a tool's coverage reads `daily_summary`: where its totals-only part begins, and what it is. */
export interface SummaryCoverage {
  since: string | null;
  note: string;
}

/** The part of a summary's input that the assembly reads. */
export interface AssemblyInput {
  range: UsageSummaryRange;
  now: Date;
  ledgerSince: string | null;
  projects: ReadonlyArray<{ id: string; path: string }>;
  lastReadAt: Readonly<Partial<Record<ExternalUsageSource, string | null>>>;
  scan: UsageScanState;
}

/** The running sums of the steps counted so far. A step is added and then let go. */
export class UsageTotals {
  all = emptyUsageAmounts();
  allViaChorus = emptyUsageAmounts();
  readonly sourceAmounts = new Map<UsageSourceId, UsageAmounts>();
  readonly sourceViaChorus = new Map<UsageSourceId, UsageAmounts>();
  readonly sessions = new Map<UsageSourceId, Set<string>>();
  readonly days = new Map<string, Partial<Record<UsageSourceId, UsageAmounts>>>();
  readonly models = new Map<string, UsageModelRow>();
  readonly projects = new Map<string, UsageAmounts>();

  add(step: Step): void {
    this.all = addUsageAmounts(this.all, step.amounts);
    addTo(this.sourceAmounts, step.source, step.amounts);
    if (step.viaChorus) {
      this.allViaChorus = addUsageAmounts(this.allViaChorus, step.amounts);
      addTo(this.sourceViaChorus, step.source, step.amounts);
    }

    const sourceSessions = this.sessions.get(step.source) ?? new Set<string>();
    sourceSessions.add(step.sessionId);
    this.sessions.set(step.source, sourceSessions);

    const day = this.days.get(step.day) ?? {};
    day[step.source] = addUsageAmounts(day[step.source] ?? emptyUsageAmounts(), step.amounts);
    this.days.set(step.day, day);

    addToModel(this.models, step.source, step.model, step.amounts);

    if (step.projectPath !== null) addTo(this.projects, step.projectPath, step.amounts);
  }
}

/** Turns the running sums and the totals-only history into the summary's lists. */
export function assemble(
  input: AssemblyInput,
  totals: UsageTotals,
  oldest: ReadonlyMap<UsageSourceId, number>,
  unpriced: ReadonlySet<string>,
  dayOf: (at: Date) => string,
  earlier: EarlierAmounts | null,
  summaryCoverage: Partial<Record<UsageSourceId, SummaryCoverage>>,
): UsageSummary {
  let { all } = totals;
  const { allViaChorus, sourceAmounts, sourceViaChorus, sessions, days, models, projects } = totals;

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

/** The local day of an instant in milliseconds, or null when there is none. */
export function dayOfMs(time: number | undefined, dayOf: (at: Date) => string): string | null {
  return time === undefined ? null : dayOf(new Date(time));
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
