import type {
  ModelPrice,
  UsageBreakdownRow,
  UsageDayBucket,
  UsageHistory,
  UsageRange,
} from "@chorus/core";

export const USAGE_RANGES: readonly { range: UsageRange; label: string; days: number }[] = [
  { range: "24h", label: "24h", days: 1 },
  { range: "7d", label: "7d", days: 7 },
  { range: "30d", label: "30d", days: 30 },
  { range: "90d", label: "90d", days: 90 },
];

export const EMPTY_PRICE: ModelPrice = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  cachedInputPerMillion: 0,
};

export function rangeDays(range: UsageRange): number {
  return USAGE_RANGES.find((entry) => entry.range === range)?.days ?? 1;
}

/** "$12.34" above a cent, "<$0.01" for a sliver, and "$0" when nothing ran. */
export function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  return "$" + usd.toFixed(2);
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return (tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1).replace(/\.0$/, "") + "M";
  }
  if (tokens >= 1_000) return Math.round(tokens / 1_000) + "k";
  return String(tokens);
}

/** "84.2%" for the cache hit rate, and "0%" when no input tokens were reported. */
export function formatCacheHitRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  return (rate * 100).toFixed(rate < 0.995 ? 1 : 0).replace(/\.0$/, "") + "%";
}

export interface UsageKpi {
  id: "cost" | "tokens" | "cache" | "turns";
  label: string;
  value: string;
  detail: string;
}

/** The four headline numbers for the selected range. */
export function usageKpis(history: UsageHistory): UsageKpi[] {
  return [
    {
      id: "cost",
      label: "Estimated cost",
      value: formatCost(history.estimatedCostUsd),
      detail: "API-equivalent, not your bill",
    },
    {
      id: "tokens",
      label: "Tokens",
      value: formatTokens(history.totalInputTokens + history.totalOutputTokens),
      detail: `${formatTokens(history.totalInputTokens)} in · ${formatTokens(history.totalOutputTokens)} out`,
    },
    {
      id: "cache",
      label: "Cache hit rate",
      value: formatCacheHitRate(history.cacheHitRate),
      detail: `${formatTokens(history.totalCachedInputTokens)} cached`,
    },
    {
      id: "turns",
      label: "Turns",
      value: history.totalTurns.toLocaleString(),
      detail: "Completed or settled",
    },
  ];
}

export interface ChartBar {
  day: string;
  label: string;
  /** 0–100, scaled against the busiest day in the range. */
  height: number;
  cost: string;
  title: string;
}

/** Daily bars scaled to the busiest day, so an empty range draws a flat baseline. */
export function chartBars(byDay: readonly UsageDayBucket[]): ChartBar[] {
  const peak = Math.max(...byDay.map((bucket) => bucket.estimatedCostUsd), 0);
  return byDay.map((bucket) => ({
    day: bucket.day,
    label: bucket.day.slice(5),
    height: peak > 0 ? Math.max(2, Math.round((bucket.estimatedCostUsd / peak) * 100)) : 0,
    cost: formatCost(bucket.estimatedCostUsd),
    title: `${bucket.day}: ${bucket.turns} ${bucket.turns === 1 ? "turn" : "turns"}, ${formatCost(bucket.estimatedCostUsd)}, ${formatTokens(bucket.inputTokens + bucket.outputTokens)} tokens`,
  }));
}

/** The price to edit: the saved override when there is one, otherwise a blank table. */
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

export function priceOrDefaults(
  row: UsageBreakdownRow,
  customPrices: Readonly<Record<string, ModelPrice>>,
): boolean {
  return Object.prototype.hasOwnProperty.call(customPrices, row.model);
}
