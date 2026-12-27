import { describe, expect, it } from "vitest";

import type { UsageBreakdownRow } from "../protocol/rpc.js";
import { TeamRoleSchema } from "../thread/threadModel.js";
import { compareCosts, sumUsage, usageOfSide, type SideUsage } from "./experimentCost.js";
import type { PairCounts } from "./pairedDecision.js";

const row = (overrides: Partial<UsageBreakdownRow> = {}): UsageBreakdownRow => ({
  profileId: "claude",
  providerKind: "claude",
  model: "opus",
  turns: 1,
  inputTokens: 1000,
  outputTokens: 100,
  cachedInputTokens: 400,
  estimatedCostUsd: 0.5,
  ...overrides,
});

const usage = (tokens: number, valueUsd: number | null = tokens / 1000): SideUsage => ({
  freshInputTokens: tokens,
  cachedInputTokens: 0,
  outputTokens: 0,
  valueUsd,
  unpricedModels: valueUsd === null ? ["mystery"] : [],
});

const counts = (onlyTeam: number, onlyOne: number, both = 20, neither = 20): PairCounts => ({
  onlyTeam,
  onlyOne,
  both,
  neither,
});

describe("the cost of one side", () => {
  it("is the sum over every thread, whatever its role", () => {
    const rows = TeamRoleSchema.options.map((role, index) =>
      row({ model: `${role}-model`, inputTokens: 1000 * (index + 1), cachedInputTokens: 100 }),
    );
    expect(rows).toHaveLength(6);
    expect(usageOfSide(rows, {})).toEqual({
      freshInputTokens: 21_000 - 600,
      cachedInputTokens: 600,
      outputTokens: 600,
      valueUsd: 3,
      unpricedModels: [],
    });
  });

  it("grows with a reviewer's tokens", () => {
    const worker = usageOfSide([row()], {});
    const reviewed = usageOfSide([row(), row({ profileId: "codex", model: "sol" })], {});
    expect(reviewed.valueUsd).toBeGreaterThan(worker.valueUsd ?? Infinity);
  });

  it("has no value when a model has no price, and says which one", () => {
    const unpriced = row({ model: "mystery", estimatedCostUsd: 0 });
    expect(usageOfSide([row(), unpriced], {})).toMatchObject({
      valueUsd: null,
      unpricedModels: ["mystery"],
    });
  });

  it("takes a free route, a price of zero and a model that used nothing as priced", () => {
    const free = row({ model: "ember-free", estimatedCostUsd: 0 });
    const own = row({ model: "local", estimatedCostUsd: 0 });
    const idle = row({
      model: "idle",
      estimatedCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
    });
    const replay = row({ providerKind: "replay", model: "replay-fast", estimatedCostUsd: 0 });
    const prices = { local: { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: 0 } };
    expect(usageOfSide([free, own, idle, replay], prices)).toMatchObject({
      valueUsd: 0,
      unpricedModels: [],
    });
  });

  it("adds up attempts, and one without a value leaves the sum without one", () => {
    expect(sumUsage([usage(1000), usage(3000)])).toEqual(usage(4000));
    expect(sumUsage([usage(1000), usage(3000, null)])).toMatchObject({
      freshInputTokens: 4000,
      valueUsd: null,
      unpricedModels: ["mystery"],
    });
    expect(sumUsage([])).toEqual(usage(0, 0));
  });
});

describe("the price of one more solved task", () => {
  it("is a range from the ends of the interval, in runs of one agent", () => {
    const cost = compareCosts({ team: usage(4000), one: usage(1000), counts: counts(15, 1) });
    expect(cost.factor).toBe(4);
    expect(cost.basis).toBe("value");
    expect(cost.extraSolved.kind).toBe("range");
    if (cost.extraSolved.kind !== "range") return;
    expect(cost.extraSolved.low).toBeCloseTo(3 / cost.gain.high, 10);
    expect(cost.extraSolved.high).toBeCloseTo(3 / cost.gain.low, 10);
    expect(cost.extraSolved.low).toBeLessThan(cost.extraSolved.high);
  });

  it("has no upper limit while the gain may be nothing", () => {
    const cost = compareCosts({ team: usage(4000), one: usage(1000), counts: counts(4, 2) });
    expect(cost.gain.low).toBeLessThanOrEqual(0);
    expect(cost.extraSolved).toEqual({ kind: "at_least", low: 3 / cost.gain.high });
  });

  it("is not given when the team solved no more tasks", () => {
    for (const same of [counts(3, 3), counts(2, 5), counts(0, 0)]) {
      const cost = compareCosts({ team: usage(4000), one: usage(1000), counts: same });
      expect(cost.extraSolved).toEqual({ kind: "no_gain" });
    }
  });

  it("is nothing when the team solves more and costs no more", () => {
    const cost = compareCosts({ team: usage(900), one: usage(1000), counts: counts(9, 0) });
    expect(cost.extraSolved).toEqual({ kind: "costs_no_more" });
  });

  it("does not change when every cost is multiplied by the same number", () => {
    const once = compareCosts({ team: usage(4000), one: usage(1500), counts: counts(15, 1) });
    const tenfold = compareCosts({
      team: usage(40_000),
      one: usage(15_000),
      counts: counts(15, 1),
    });
    expect(tenfold.factor).toBeCloseTo(once.factor ?? NaN, 10);
    expect(tenfold.extraSolved).toEqual(once.extraSolved);
  });

  it("compares tokens when a value is missing on either side", () => {
    const cost = compareCosts({
      team: usage(6000, null),
      one: usage(1000),
      counts: counts(15, 1),
    });
    expect(cost).toMatchObject({ basis: "tokens", factor: 6 });
  });

  it("knows no factor when one agent used no tokens", () => {
    const cost = compareCosts({ team: usage(6000), one: usage(0, 0), counts: counts(15, 1) });
    expect(cost.factor).toBeNull();
    expect(cost.extraSolved).toEqual({ kind: "unknown" });
  });
});

describe("the cost of a solved task", () => {
  it("counts the failed attempts of a side too", () => {
    const cost = compareCosts({
      team: usage(8000),
      one: usage(4000),
      counts: counts(1, 0, 1, 2),
    });
    expect(cost.perSolved.team).toEqual({ tokens: 4000, valueUsd: 4 });
    expect(cost.perSolved.one).toEqual({ tokens: 4000, valueUsd: 4 });
  });

  it("is missing for a side that solved nothing", () => {
    const cost = compareCosts({ team: usage(1), one: usage(1), counts: counts(2, 0, 0, 3) });
    expect(cost.perSolved.one).toBeNull();
    expect(cost.perSolved.team).not.toBeNull();
  });
});
