import type { ModelPrice } from "../preferences.js";
import type { UsageBreakdownRow } from "../protocol/rpc.js";
import { gainInterval, type PairCounts } from "./pairedDecision.js";

/** Everything the threads of one side used, whatever their role and whether or not it helped. */
export interface SideUsage {
  readonly freshInputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  /** At API prices, cache writes counted as input; null when a model has no price. */
  readonly valueUsd: number | null;
  readonly unpricedModels: string[];
}

/** What one more solved task costs, in runs of one agent. */
export type ExtraSolvedPrice =
  | { readonly kind: "no_gain" | "costs_no_more" | "unknown" }
  | { readonly kind: "at_least"; readonly low: number }
  | { readonly kind: "range"; readonly low: number; readonly high: number };

interface CostPerSolved {
  readonly tokens: number;
  readonly valueUsd: number | null;
}

export interface CostComparison {
  /** Team cost divided by one-agent cost; null when one agent's cost is not known. */
  readonly factor: number | null;
  readonly basis: "value" | "tokens";
  readonly gain: { readonly low: number; readonly high: number };
  readonly extraSolved: ExtraSolvedPrice;
  /** Null for a side that solved nothing. */
  readonly perSolved: { readonly team: CostPerSolved | null; readonly one: CostPerSolved | null };
}

/** `rows` are all usage rows of the side's own data folder, so no thread of it can be missed. */
export function usageOfSide(
  rows: readonly UsageBreakdownRow[],
  prices: Readonly<Record<string, ModelPrice>>,
): SideUsage {
  const unpriced = rows.filter(
    (row) =>
      row.estimatedCostUsd === 0 &&
      row.inputTokens + row.outputTokens > 0 &&
      row.providerKind !== "replay" &&
      !/-free$/i.test(row.model) &&
      !Object.hasOwn(prices, row.model),
  );
  const sum = (of: (row: UsageBreakdownRow) => number): number =>
    rows.reduce((total, row) => total + of(row), 0);
  return {
    freshInputTokens: sum((row) => Math.max(0, row.inputTokens - row.cachedInputTokens)),
    cachedInputTokens: sum((row) => row.cachedInputTokens),
    outputTokens: sum((row) => row.outputTokens),
    valueUsd: unpriced.length > 0 ? null : sum((row) => row.estimatedCostUsd),
    unpricedModels: [...new Set(unpriced.map((row) => row.model))].sort(),
  };
}

export function sumUsage(sides: readonly SideUsage[]): SideUsage {
  const sum = (of: (side: SideUsage) => number): number =>
    sides.reduce((total, side) => total + of(side), 0);
  return {
    freshInputTokens: sum((side) => side.freshInputTokens),
    cachedInputTokens: sum((side) => side.cachedInputTokens),
    outputTokens: sum((side) => side.outputTokens),
    valueUsd: sides.some((side) => side.valueUsd === null)
      ? null
      : sum((side) => side.valueUsd ?? 0),
    unpricedModels: [...new Set(sides.flatMap((side) => side.unpricedModels))].sort(),
  };
}

export function totalTokens(usage: SideUsage): number {
  return usage.freshInputTokens + usage.cachedInputTokens + usage.outputTokens;
}

/** `team` and `one` are the sums over all finished pairs, solved or not. */
export function compareCosts(input: {
  readonly team: SideUsage;
  readonly one: SideUsage;
  readonly counts: PairCounts;
}): CostComparison {
  const { team, one, counts } = input;
  const gain = gainInterval(counts);
  const hasValues = team.valueUsd !== null && one.valueUsd !== null && one.valueUsd > 0;
  const basis = hasValues ? "value" : "tokens";
  const costOf = (side: SideUsage): number =>
    hasValues ? (side.valueUsd ?? 0) : totalTokens(side);
  const factor = costOf(one) > 0 ? costOf(team) / costOf(one) : null;
  return {
    factor,
    basis,
    gain,
    extraSolved: priceExtraSolved(factor, gain, counts.onlyTeam > counts.onlyOne),
    perSolved: {
      team: costPerSolved(team, counts.both + counts.onlyTeam),
      one: costPerSolved(one, counts.both + counts.onlyOne),
    },
  };
}

function priceExtraSolved(
  factor: number | null,
  gain: { readonly low: number; readonly high: number },
  isTeamAhead: boolean,
): ExtraSolvedPrice {
  if (!isTeamAhead) return { kind: "no_gain" };
  if (factor === null) return { kind: "unknown" };
  if (factor <= 1) return { kind: "costs_no_more" };
  const low = (factor - 1) / gain.high;
  return gain.low <= 0
    ? { kind: "at_least", low }
    : { kind: "range", low, high: (factor - 1) / gain.low };
}

function costPerSolved(usage: SideUsage, solved: number): CostPerSolved | null {
  if (solved === 0) return null;
  return {
    tokens: totalTokens(usage) / solved,
    valueUsd: usage.valueUsd === null ? null : usage.valueUsd / solved,
  };
}
