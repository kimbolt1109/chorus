import type { UsageSummary } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { USAGE_SUMMARY_MAX_AGE_MS, UsageSummaryMemo } from "./usageSummaryMemo.js";

function aSummary(marker: string): UsageSummary {
  return { generatedAt: marker } as UsageSummary;
}

describe("UsageSummaryMemo", () => {
  it("returns the written summary inside the max age for the same range and key", () => {
    const memo = new UsageSummaryMemo();
    const summary = aSummary("first");
    memo.write("7d", "key", 1_000, summary);
    expect(memo.read("7d", "key", 1_000)).toBe(summary);
    expect(memo.read("7d", "key", 1_000 + USAGE_SUMMARY_MAX_AGE_MS - 1)).toBe(summary);
  });

  it("returns null for a different key", () => {
    const memo = new UsageSummaryMemo();
    memo.write("7d", "key", 1_000, aSummary("first"));
    expect(memo.read("7d", "other", 1_000)).toBeNull();
  });

  it("returns null at exactly the max age", () => {
    const memo = new UsageSummaryMemo();
    memo.write("7d", "key", 1_000, aSummary("first"));
    expect(memo.read("7d", "key", 1_000 + USAGE_SUMMARY_MAX_AGE_MS)).toBeNull();
  });

  it("keeps one entry per range without overwriting the others", () => {
    const memo = new UsageSummaryMemo();
    const weekly = aSummary("weekly");
    const all = aSummary("all");
    memo.write("7d", "key", 1_000, weekly);
    memo.write("all", "key", 1_000, all);
    expect(memo.read("7d", "key", 1_000)).toBe(weekly);
    expect(memo.read("all", "key", 1_000)).toBe(all);
    expect(memo.read("30d", "key", 1_000)).toBeNull();
  });
});
