import type { ModelPrice } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { valueStep, type TokenCounts } from "./usageStepValue.js";

function valueOf(
  counts: Partial<TokenCounts>,
  model: string,
  customPrices: Record<string, ModelPrice> = {},
): number | null {
  const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  return valueStep({ ...none, ...counts }, model, "claude_code", null, customPrices, new Set())
    .valueUsd;
}

describe("valueStep", () => {
  // Session counts and costs as Claude Code itself reported them (docs/research/fixtures/claude).
  it.each([
    {
      session: "plain-question",
      counts: { input: 1179, output: 16, cacheWrite: 38_329, cacheWrite1h: 38_329 },
      reported: 0.0077917,
    },
    {
      session: "subagent-agent-tool",
      counts: {
        input: 1227,
        output: 418,
        cacheRead: 12_130,
        cacheWrite: 10_520,
        cacheWrite1h: 6_868,
      },
      reported: 0.0022831,
    },
  ])("gives the cost Claude Code reported for $session", ({ counts, reported }) => {
    expect(valueOf(counts, "claude-haiku-5-5")).toBeCloseTo(reported, 10);
  });

  it("prices a cache write without a stated lifetime at the five-minute rate", () => {
    expect(valueOf({ cacheWrite: 1_000_000 }, "claude-sonnet-4-5")).toBeCloseTo(3.75, 10);
  });

  it("uses the owner's own cache-write price for every write", () => {
    const own: ModelPrice = {
      inputPerMillion: 1,
      outputPerMillion: 1,
      cachedInputPerMillion: 1,
      cacheWritePerMillion: 3,
    };

    const value = valueOf({ cacheWrite: 1_000_000, cacheWrite1h: 1_000_000 }, "mine", {
      mine: own,
    });

    expect(value).toBeCloseTo(3, 10);
  });
});
