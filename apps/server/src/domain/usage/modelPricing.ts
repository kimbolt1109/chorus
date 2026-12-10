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
  // Claude Fable, from Anthropic's published prices (the claude-api skill's model table, 2026-11).
  // Cache writes are the 5-minute rate. Each release has its own entry, newest first; a later
  // release (fable-5-3, fable-6) matches none and is listed as unpriced until it is added here.
  {
    match: /fable-5[-.]2\b/i,
    price: {
      inputPerMillion: 8,
      outputPerMillion: 40,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 10,
    },
  },
  {
    match: /fable-5[-.]1\b/i,
    price: {
      inputPerMillion: 10,
      outputPerMillion: 50,
      cachedInputPerMillion: 0.25,
      cacheWritePerMillion: 12.5,
    },
  },
  {
    match: /fable-5(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 10,
      outputPerMillion: 50,
      cachedInputPerMillion: 1,
      cacheWritePerMillion: 12.5,
    },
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
 * A route that costs nothing: its id ends in `-free`, like OpenCode's `muse-ember-1.1-free` or
 * `opencode-go/muse-ember-1.1-free`. Only the end counts, so a `free` inside the id (`freedom-9`,
 * `x-free-tier`) is not one.
 */
function isFreeRoute(model: string): boolean {
  return /-free$/i.test(model);
}

/**
 * The price of one model: a `preferences.customPrices` entry for the exact model wins, then `$0`
 * for replay and for a free route, then the built-in table, then `$0`.
 */
export function priceForModel(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
): ModelPrice {
  const custom = customPrices[model];
  if (custom !== undefined) return custom;
  if (providerKind === "replay" || isFreeRoute(model)) return ZERO_PRICE;
  return PRICE_TABLE.find((entry) => entry.match.test(model))?.price ?? ZERO_PRICE;
}

/**
 * The price for a model, or null when neither the owner nor the table has one. A free route is
 * priced at `$0`, so it is not listed as unpriced, unless the owner set a price for it.
 */
export function findModelPrice(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
): ModelPrice | null {
  if (Object.hasOwn(customPrices, model)) return customPrices[model] ?? null;
  if (providerKind === "replay" || isFreeRoute(model)) return ZERO_PRICE;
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
