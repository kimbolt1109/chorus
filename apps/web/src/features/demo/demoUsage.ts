import type {
  UsageAmounts,
  UsageCoverage,
  UsageDay,
  UsageDayBucket,
  UsageHistory,
  UsageModelRow,
  UsageProjectRow,
  UsageRange,
  UsageSourceId,
  UsageSourceSummary,
  UsageSummary,
  UsageSummaryRange,
} from "@chorus/core";
import { addUsageAmounts, emptyUsageAmounts } from "@chorus/core";

const MODELS = [
  {
    profileId: "claude",
    providerKind: "claude",
    model: "opus-5.5",
    turns: 9,
    inputTokens: 180_000,
    outputTokens: 42_000,
    cachedInputTokens: 120_000,
    estimatedCostUsd: 3.1,
  },
  {
    profileId: "codex",
    providerKind: "codex",
    model: "gpt-6.2-sol",
    turns: 4,
    inputTokens: 60_000,
    outputTokens: 18_000,
    cachedInputTokens: 30_000,
    estimatedCostUsd: 0.92,
  },
];

function dayCountFor(range: UsageRange): number {
  if (range === "24h") return 1;
  if (range === "7d") return 7;
  if (range === "30d") return 30;
  return 90;
}

/** Demo-mode usage history: the same shape the server returns, without a database. */
export function demoUsageHistory(range: UsageRange, now = Date.now()): UsageHistory {
  const days = dayCountFor(range);
  const byDay: UsageDayBucket[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(now - offset * 86_400_000);
    const turns = 1 + ((offset * 3) % 4);
    byDay.push({
      day: date.toISOString().slice(0, 10),
      turns,
      inputTokens: turns * 18_000,
      outputTokens: turns * 4_200,
      cachedInputTokens: turns * 11_000,
      estimatedCostUsd: turns * 0.31,
    });
  }
  const totalInputTokens = byDay.reduce((sum, day) => sum + day.inputTokens, 0);
  const totalOutputTokens = byDay.reduce((sum, day) => sum + day.outputTokens, 0);
  const totalCachedInputTokens = byDay.reduce((sum, day) => sum + day.cachedInputTokens, 0);
  return {
    range,
    totalTurns: byDay.reduce((sum, day) => sum + day.turns, 0),
    totalInputTokens,
    totalOutputTokens,
    totalCachedInputTokens,
    cacheHitRate: totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : 0,
    estimatedCostUsd: byDay.reduce((sum, day) => sum + day.estimatedCostUsd, 0),
    byModel: MODELS,
    byDay,
  };
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const SOURCES: readonly UsageSourceId[] = ["claude_code", "codex", "opencode", "antigravity"];

const RANGE_DAYS: Record<UsageSummaryRange, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
  "90d": 90,
  all: 120,
};

/** Tokens a tool spends on an average day, before each day's wobble. */
const DAILY_TOKENS: Readonly<Record<UsageSourceId, number>> = {
  claude_code: 43_000_000,
  codex: 12_600_000,
  opencode: 3_350_000,
  antigravity: 270_000,
};

const DAILY_SESSIONS: Readonly<Record<UsageSourceId, number>> = {
  claude_code: 9,
  codex: 3,
  opencode: 2,
  antigravity: 1,
};

/** The share of each tool's tokens that ran through Uriel. */
const VIA_URIEL: Readonly<Record<UsageSourceId, number>> = {
  claude_code: 0.41,
  codex: 0.22,
  opencode: 0.09,
  antigravity: 1,
};

interface DemoModel {
  source: UsageSourceId;
  model: string;
  /** This model's share of its tool's tokens. */
  share: number;
  /** API-equivalent USD per million tokens, or null when no price is known. */
  usdPerMillion: number | null;
}

const DEMO_MODELS: readonly DemoModel[] = [
  { source: "claude_code", model: "claude-opus-4-5", share: 0.83, usdPerMillion: 3.4 },
  { source: "claude_code", model: "claude-sonnet-4-5", share: 0.17, usdPerMillion: 2.1 },
  { source: "codex", model: "gpt-5-codex", share: 1, usdPerMillion: 2.43 },
  { source: "opencode", model: "deepseek/deepseek-v4.1-flash", share: 0.62, usdPerMillion: null },
  { source: "opencode", model: "glm-5.1", share: 0.38, usdPerMillion: 2.5 },
  { source: "antigravity", model: "gemini-4-neon-high", share: 1, usdPerMillion: null },
];

const DEMO_PROJECTS: readonly { path: string; weight: number }[] = [
  { path: "C:/work/chorus", weight: 0.47 },
  { path: "C:/work/ledgerline", weight: 0.25 },
  { path: "C:/work/harbor-site", weight: 0.17 },
  { path: "C:/Users/user/Downloads/experiments", weight: 0.11 },
];

/** Accepts only a known range; anything else reads as the default 7 days. */
export function demoUsageRange(value: unknown): UsageSummaryRange {
  return value === "today" || value === "30d" || value === "90d" || value === "all" ? value : "7d";
}

/** Demo-mode usage summary: synthetic, realistic, and internally consistent. */
export function demoUsageSummary(range: UsageSummaryRange, now = Date.now()): UsageSummary {
  const days = RANGE_DAYS[range];
  const cells: { date: string; model: DemoModel; amounts: UsageAmounts }[] = [];
  const sessionsBySource = new Map<UsageSourceId, number>();
  const dates: string[] = [];
  for (let dayIndex = 0; dayIndex < days; dayIndex += 1) {
    const date = dateKey(now - (days - 1 - dayIndex) * DAY_MS);
    dates.push(date);
    SOURCES.forEach((source, sourceIndex) => {
      const factor = wobble(dayIndex, sourceIndex);
      sessionsBySource.set(
        source,
        (sessionsBySource.get(source) ?? 0) + Math.round(DAILY_SESSIONS[source] * factor),
      );
      const sourceTokens = DAILY_TOKENS[source] * factor;
      for (const model of DEMO_MODELS.filter((entry) => entry.source === source)) {
        cells.push({
          date,
          model,
          amounts: amountsFor(Math.round(sourceTokens * model.share), model.usdPerMillion),
        });
      }
    });
  }

  const sourceTotals = new Map<UsageSourceId, UsageAmounts>();
  for (const cell of cells) {
    sourceTotals.set(
      cell.model.source,
      addUsageAmounts(sourceTotals.get(cell.model.source) ?? emptyUsageAmounts(), cell.amounts),
    );
  }
  const totals = SOURCES.reduce(
    (sum, source) => addUsageAmounts(sum, sourceTotals.get(source) ?? emptyUsageAmounts()),
    emptyUsageAmounts(),
  );
  const viaChorusTotal = SOURCES.reduce(
    (sum, source) =>
      addUsageAmounts(
        sum,
        scaled(sourceTotals.get(source) ?? emptyUsageAmounts(), VIA_URIEL[source]),
      ),
    emptyUsageAmounts(),
  );

  const byDay: UsageDay[] = dates.map((date) => {
    const bySource: Partial<Record<UsageSourceId, UsageAmounts>> = {};
    for (const cell of cells) {
      // Antigravity keeps no per-day records, so only its totals appear.
      if (cell.date !== date || cell.model.source === "antigravity") continue;
      bySource[cell.model.source] = addUsageAmounts(
        bySource[cell.model.source] ?? emptyUsageAmounts(),
        cell.amounts,
      );
    }
    return { date, bySource };
  });

  const modelRows = new Map<string, UsageModelRow>();
  for (const cell of cells) {
    const key = cell.model.source + ":" + cell.model.model;
    modelRows.set(key, {
      source: cell.model.source,
      model: cell.model.model,
      amounts: addUsageAmounts(modelRows.get(key)?.amounts ?? emptyUsageAmounts(), cell.amounts),
    });
  }
  const byModel = [...modelRows.values()].sort(
    (a, b) => b.amounts.totalTokens - a.amounts.totalTokens,
  );

  const coverage = coverageFor(now);
  const bySource: UsageSourceSummary[] = SOURCES.flatMap((source) => {
    const amounts = sourceTotals.get(source);
    if (amounts === undefined || amounts.totalTokens <= 0) return [];
    return [
      {
        source,
        amounts,
        viaChorus: scaled(amounts, VIA_URIEL[source]),
        sessions: sessionsBySource.get(source) ?? 0,
        coverage: coverage[source],
      },
    ];
  });

  const byProject: UsageProjectRow[] = DEMO_PROJECTS.map((project) => ({
    path: project.path,
    projectId: project.path.startsWith("C:/work/") ? project.path.slice("C:/work/".length) : null,
    amounts: scaled(totals, project.weight),
  }));

  const activeDays = new Set(
    cells.filter((cell) => cell.amounts.totalTokens > 0).map((cell) => cell.date),
  ).size;

  return {
    range,
    generatedAt: isoAt(now),
    totals: {
      ...totals,
      sessions: [...sessionsBySource.values()].reduce((sum, count) => sum + count, 0),
      activeDays,
      viaChorus: viaChorusTotal,
    },
    bySource,
    byDay,
    byModel,
    byProject,
    unpricedModels: DEMO_MODELS.filter((model) => model.usdPerMillion === null).map(
      (model) => model.model,
    ),
    scan: { running: false, lastFinishedAt: isoAt(now - 2 * MINUTE_MS) },
  };
}

/** Two notes as long as the real ones (about 200 characters), so the page is tried against them. */
const CLAUDE_NOTE =
  "Includes 412m tokens from Nov 11 to Dec 2 that Claude Code has since deleted, taken from its own daily totals: one total per day, with no input, output or cache split, no per-message detail and no dollar value.";
const OPENCODE_NOTE =
  "Includes 58m tokens from before Nov 20 that OpenCode keeps only as a running total in its newer tables: one figure per model, with no per-day detail and no per-message split.";

function coverageFor(now: number): Record<UsageSourceId, UsageCoverage> {
  const lastRead = isoAt(now - 2 * MINUTE_MS);
  return {
    claude_code: {
      since: dateKey(now - 14 * DAY_MS),
      lastReadAt: lastRead,
      detail: "per_message",
      viaChorusExactSince: dateKey(now - 14 * DAY_MS),
      note: CLAUDE_NOTE,
    },
    codex: {
      since: dateKey(now - 14 * DAY_MS),
      lastReadAt: lastRead,
      detail: "per_message",
      viaChorusExactSince: dateKey(now - 14 * DAY_MS),
      note: null,
    },
    opencode: {
      since: dateKey(now - 30 * DAY_MS),
      lastReadAt: lastRead,
      detail: "daily_summary",
      viaChorusExactSince: dateKey(now - 7 * DAY_MS),
      note: OPENCODE_NOTE,
    },
    antigravity: {
      since: null,
      lastReadAt: null,
      detail: "chorus_only",
      viaChorusExactSince: null,
      note: "Keeps no records: only what ran through Uriel.",
    },
  };
}

/** A stable factor between 0.6 and 1.4 for one tool on one day, so no two days match. */
function wobble(dayIndex: number, salt: number): number {
  const seed = Math.sin((dayIndex + 1) * 12.9898 + (salt + 1) * 78.233) * 43_758.5453;
  return 0.6 + (seed - Math.floor(seed)) * 0.8;
}

function amountsFor(tokens: number, usdPerMillion: number | null): UsageAmounts {
  const inputTokens = Math.round(tokens * 0.044);
  const outputTokens = Math.round(tokens * 0.0099);
  const cacheWriteTokens = Math.round(tokens * 0.02);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: tokens - inputTokens - outputTokens - cacheWriteTokens,
    cacheWriteTokens,
    reasoningTokens: Math.round(outputTokens * 0.35),
    totalTokens: tokens,
    valueUsd:
      usdPerMillion === null ? null : Math.round((tokens / 1_000_000) * usdPerMillion * 100) / 100,
  };
}

function scaled(amounts: UsageAmounts, factor: number): UsageAmounts {
  const inputTokens = Math.round(amounts.inputTokens * factor);
  const outputTokens = Math.round(amounts.outputTokens * factor);
  const cacheReadTokens = Math.round(amounts.cacheReadTokens * factor);
  const cacheWriteTokens = Math.round(amounts.cacheWriteTokens * factor);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: Math.round(amounts.reasoningTokens * factor),
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    valueUsd: amounts.valueUsd === null ? null : Math.round(amounts.valueUsd * factor * 100) / 100,
  };
}

/** The local calendar day of a timestamp, as YYYY-MM-DD. */
function dateKey(time: number): string {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function isoAt(time: number): string {
  return new Date(time).toISOString();
}
