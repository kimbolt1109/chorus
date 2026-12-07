import type { UsageDayBucket, UsageHistory, UsageRange } from "@chorus/core";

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
