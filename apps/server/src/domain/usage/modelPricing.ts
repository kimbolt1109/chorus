import type { ModelPrice } from "@chorus/core";

/** USD per million tokens, in the order input / output / cached input. */
const ZERO_PRICE: ModelPrice = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  cachedInputPerMillion: 0,
};

/**
 * API-equivalent list prices, matched on the model name the CLI reports. The names differ per
 * CLI (`opus`, `gpt-6.2-sol`, `gemini-4-neon-high`), so the family is matched by substring.
 */
const PRICE_TABLE: ReadonlyArray<{ readonly match: RegExp; readonly price: ModelPrice }> = [
  {
    match: /opus/i,
    price: { inputPerMillion: 15, outputPerMillion: 75, cachedInputPerMillion: 1.5 },
  },
  {
    match: /sonnet/i,
    price: { inputPerMillion: 3, outputPerMillion: 15, cachedInputPerMillion: 0.3 },
  },
  {
    match: /haiku/i,
    price: { inputPerMillion: 0.8, outputPerMillion: 4, cachedInputPerMillion: 0.08 },
  },
  {
    match: /gpt|codex/i,
    price: { inputPerMillion: 1.25, outputPerMillion: 10, cachedInputPerMillion: 0.125 },
  },
  {
    match: /gemini|antigravity|agy/i,
    price: { inputPerMillion: 1.25, outputPerMillion: 10, cachedInputPerMillion: 0.31 },
  },
];

/**
 * The price of one model: a `preferences.customPrices` entry for the exact model wins, then the
 * built-in table, then `$0`. The table prices replay at `$0`.
 */
export function priceForModel(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
): ModelPrice {
  const custom = customPrices[model];
  if (custom !== undefined) return custom;
  if (providerKind === "replay") return ZERO_PRICE;
  return PRICE_TABLE.find((entry) => entry.match.test(model))?.price ?? ZERO_PRICE;
}

/** The price for a model, or null when neither the owner nor the table has one. */
export function findModelPrice(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
): ModelPrice | null {
  if (Object.hasOwn(customPrices, model)) return customPrices[model] ?? null;
  if (providerKind === "replay") return ZERO_PRICE;
  return PRICE_TABLE.find((entry) => entry.match.test(model))?.price ?? null;
}

/**
 * What one record cost. Cached input is billed at the cache-read rate, so it is taken out of
 * the input tokens instead of being counted twice.
 */
export function estimateCostUsd(
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
  },
  price: ModelPrice,
): number {
  const cached = usage.cachedInputTokens;
  const fresh = Math.max(0, usage.inputTokens - cached);
  return (
    (fresh * price.inputPerMillion +
      cached * price.cachedInputPerMillion +
      usage.outputTokens * price.outputPerMillion) /
    1_000_000
  );
}
