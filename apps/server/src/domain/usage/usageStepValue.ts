import type { ModelPrice, UsageAmounts, UsageSourceId } from "@chorus/core";

import { findModelPrice } from "@/domain/usage/modelPricing.js";

/** The provider kind whose price table fits each tool. */
const PRICE_KIND: Readonly<Record<UsageSourceId, string>> = {
  claude_code: "claude",
  codex: "codex",
  opencode: "acp",
  antigravity: "acp",
};

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

/** The amounts of one step. A model with tokens and no value is added to `unpriced`. */
export function valueStep(
  counts: TokenCounts,
  model: string,
  source: UsageSourceId,
  reportedCostUsd: number | null,
  customPrices: Record<string, ModelPrice>,
  unpriced: Set<string>,
): UsageAmounts {
  const totalTokens = counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
  let valueUsd: number | null = null;
  if (reportedCostUsd !== null && Number.isFinite(reportedCostUsd) && reportedCostUsd > 0) {
    // OpenCode records a cost of 0 on every message here, so only a positive cost is trusted.
    valueUsd = reportedCostUsd;
  } else {
    const price = findModelPrice(
      model,
      PRICE_KIND[source],
      customPrices,
      counts.input + counts.cacheRead + counts.cacheWrite,
    );
    if (price !== null) {
      valueUsd =
        (counts.input * price.inputPerMillion +
          counts.output * price.outputPerMillion +
          counts.cacheRead * price.cachedInputPerMillion +
          counts.cacheWrite * (price.cacheWritePerMillion ?? price.inputPerMillion)) /
        1_000_000;
    } else if (totalTokens > 0) {
      unpriced.add(model);
    }
  }
  return {
    inputTokens: counts.input,
    outputTokens: counts.output,
    cacheReadTokens: counts.cacheRead,
    cacheWriteTokens: counts.cacheWrite,
    reasoningTokens: counts.reasoning,
    totalTokens,
    valueUsd,
  };
}
