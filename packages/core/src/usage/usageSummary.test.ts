import { describe, expect, it } from "vitest";

import {
  addUsageAmounts,
  emptyUsageAmounts,
  UsageDaySchema,
  UsageSummarySchema,
} from "./usageSummary.js";

const some = { ...emptyUsageAmounts(), inputTokens: 10, outputTokens: 5, totalTokens: 15 };

describe("usage amounts", () => {
  it("starts empty with no value", () => {
    expect(emptyUsageAmounts()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      valueUsd: null,
    });
  });

  it("adds every count", () => {
    expect(addUsageAmounts(some, some)).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
    });
  });

  it("keeps the value missing only when both sides lack one", () => {
    expect(addUsageAmounts(some, some).valueUsd).toBeNull();
    expect(addUsageAmounts({ ...some, valueUsd: 1.5 }, some).valueUsd).toBe(1.5);
    expect(addUsageAmounts({ ...some, valueUsd: 1.5 }, { ...some, valueUsd: 2 }).valueUsd).toBe(
      3.5,
    );
  });
});

describe("usage summary schema", () => {
  it("accepts a day that lists only some tools", () => {
    expect(
      UsageDaySchema.parse({ date: "2026-12-01", bySource: { codex: some } }).bySource,
    ).toEqual({
      codex: some,
    });
  });

  it("rejects a day that is not a calendar date", () => {
    expect(UsageDaySchema.safeParse({ date: "Dec 1", bySource: {} }).success).toBe(false);
  });

  it("accepts an empty summary", () => {
    const amounts = emptyUsageAmounts();
    const parsed = UsageSummarySchema.parse({
      range: "7d",
      generatedAt: "2026-12-09T00:00:00.000Z",
      totals: { ...amounts, sessions: 0, activeDays: 0, viaChorus: amounts },
      bySource: [],
      byDay: [],
      byModel: [],
      byProject: [],
      unpricedModels: [],
      scan: { running: false, lastFinishedAt: null },
    });
    expect(parsed.totals.viaChorus.totalTokens).toBe(0);
  });

  it("rejects a negative count", () => {
    expect(
      UsageSummarySchema.shape.totals.safeParse({
        ...emptyUsageAmounts(),
        inputTokens: -1,
        sessions: 0,
        activeDays: 0,
        viaChorus: emptyUsageAmounts(),
      }).success,
    ).toBe(false);
  });
});
