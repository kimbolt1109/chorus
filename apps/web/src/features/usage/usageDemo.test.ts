import { UsageSummarySchema, type UsageSummaryRange } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoUsageRange, demoUsageSummary } from "@/features/demo/demoUsage";

const RANGES: readonly UsageSummaryRange[] = ["today", "7d", "30d", "90d", "all"];

describe("demo usage summary", () => {
  it.each(RANGES)("matches the usage summary contract for %s", (range) => {
    expect(UsageSummarySchema.safeParse(demoUsageSummary(range)).success).toBe(true);
  });

  it("adds the tools up to the totals", () => {
    const summary = demoUsageSummary("7d");
    const byTool = summary.bySource.reduce((sum, entry) => sum + entry.amounts.totalTokens, 0);
    const byModel = summary.byModel.reduce((sum, row) => sum + row.amounts.totalTokens, 0);
    expect(summary.totals.totalTokens).toBe(byTool);
    expect(summary.totals.totalTokens).toBe(byModel);
  });

  it("gives one day per calendar day of the range", () => {
    expect(demoUsageSummary("30d").byDay).toHaveLength(30);
    expect(demoUsageSummary("today").byDay).toHaveLength(1);
  });

  it("reads an unknown range as the default week", () => {
    expect(demoUsageRange("bogus")).toBe("7d");
    expect(demoUsageRange(undefined)).toBe("7d");
    expect(demoUsageRange("all")).toBe("all");
  });
});
