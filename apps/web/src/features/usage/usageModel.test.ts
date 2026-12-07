import { describe, expect, it } from "vitest";

import type { UsageDayBucket, UsageHistory } from "@chorus/core";

import {
  chartBars,
  EMPTY_PRICE,
  formatCacheHitRate,
  formatCost,
  formatTokens,
  priceForModel,
  rangeDays,
  usageKpis,
  withModelPrice,
} from "./usageModel";

function history(overrides: Partial<UsageHistory> = {}): UsageHistory {
  return {
    range: "7d",
    totalTurns: 12,
    totalInputTokens: 240_000,
    totalOutputTokens: 60_000,
    totalCachedInputTokens: 180_000,
    cacheHitRate: 0.75,
    estimatedCostUsd: 4.25,
    byModel: [],
    byDay: [],
    ...overrides,
  };
}

describe("usage formatting", () => {
  it("formats cost at cent precision with a sliver and zero case", () => {
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(4.256)).toBe("$4.26");
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(940)).toBe("940");
    expect(formatTokens(1_400)).toBe("1k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    expect(formatTokens(25_000_000)).toBe("25M");
  });

  it("formats the cache hit rate", () => {
    expect(formatCacheHitRate(0)).toBe("0%");
    expect(formatCacheHitRate(0.842)).toBe("84.2%");
    expect(formatCacheHitRate(1)).toBe("100%");
  });

  it("maps a range to its day count", () => {
    expect(rangeDays("24h")).toBe(1);
    expect(rangeDays("90d")).toBe(90);
  });
});

describe("usageKpis", () => {
  it("summarises cost, combined tokens, cache hit rate, and turns", () => {
    const kpis = usageKpis(history());
    expect(kpis.map((kpi) => kpi.id)).toEqual(["cost", "tokens", "cache", "turns"]);
    expect(kpis[0]?.value).toBe("$4.25");
    expect(kpis[1]?.value).toBe("300k");
    expect(kpis[1]?.detail).toBe("240k in · 60k out");
    expect(kpis[2]?.value).toBe("75%");
    expect(kpis[3]?.value).toBe("12");
  });
});

describe("chartBars", () => {
  const buckets: UsageDayBucket[] = [
    {
      day: "2026-12-01",
      turns: 1,
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 0,
      estimatedCostUsd: 0.5,
    },
    {
      day: "2026-12-02",
      turns: 3,
      inputTokens: 5000,
      outputTokens: 900,
      cachedInputTokens: 100,
      estimatedCostUsd: 2,
    },
  ];

  it("scales each bar against the busiest day", () => {
    const bars = chartBars(buckets);
    expect(bars.map((bar) => bar.height)).toEqual([25, 100]);
    expect(bars[0]?.label).toBe("12-01");
    expect(bars[1]?.title).toContain("3 turns");
    expect(bars[1]?.cost).toBe("$2.00");
  });

  it("draws nothing for an empty range", () => {
    expect(chartBars([])).toEqual([]);
    expect(chartBars([{ ...buckets[0]!, estimatedCostUsd: 0 }])[0]?.height).toBe(0);
  });
});

describe("custom prices", () => {
  it("returns a blank table for a model without an override", () => {
    expect(priceForModel("opus-5.5", {})).toEqual(EMPTY_PRICE);
  });

  it("adds one model without dropping the others", () => {
    const price = { inputPerMillion: 15, outputPerMillion: 75, cachedInputPerMillion: 1.5 };
    const saved = withModelPrice({ "gpt-6.2-sol": price }, "opus-5.5", price);
    expect(Object.keys(saved).sort()).toEqual(["gpt-6.2-sol", "opus-5.5"]);
    expect(priceForModel("opus-5.5", saved)).toEqual(price);
  });
});
