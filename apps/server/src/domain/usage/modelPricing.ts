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
interface PriceTableEntry {
  readonly match: RegExp;
  readonly price: ModelPrice;
  /** The price for a prompt over `overTokens` tokens, where a model has two list prices. */
  readonly longPrompt?: { readonly overTokens: number; readonly price: ModelPrice };
}

/**
 * USD per million tokens, first match wins. Claude prices are Anthropic's list prices of
 * 2026-12-11 (https://platform.claude.com/docs/en/about-claude/pricing.md), cache write at the
 * 5-minute rate (`valueStep` prices the one-hour part), matched per version: a version not listed here matches none of the Claude
 * entries and is shown as unpriced until it is added.
 */
const PRICE_TABLE: ReadonlyArray<PriceTableEntry> = [
  // Claude Fable, from Anthropic's published prices (the claude-api skill's model table, 2026-11).
  // Cache writes are the 5-minute rate. Each release has its own entry, newest first; a later
  // release (fable-5-3, fable-6) matches none and is listed as unpriced until it is added here.
  {
    match: /(?:fable|mythos)-5[-.]2\b/i,
    price: {
      inputPerMillion: 8,
      outputPerMillion: 40,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 10,
    },
  },
  {
    match: /(?:fable|mythos)-5[-.]1\b/i,
    price: {
      inputPerMillion: 10,
      outputPerMillion: 50,
      cachedInputPerMillion: 0.25,
      cacheWritePerMillion: 12.5,
    },
  },
  {
    match: /(?:fable|mythos)-5(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 10,
      outputPerMillion: 50,
      cachedInputPerMillion: 1,
      cacheWritePerMillion: 12.5,
    },
  },
  // Anthropic's list prices as of 2026-12-11, per version (see the table comment above).
  {
    match: /opus-5[-.]5\b/i,
    price: {
      inputPerMillion: 4,
      outputPerMillion: 20,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 5,
    },
  },
  {
    match: /opus-5(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 5,
      outputPerMillion: 25,
      cachedInputPerMillion: 0.5,
      cacheWritePerMillion: 6.25,
    },
  },
  {
    match: /opus-4[-.][5-8]\b/i,
    price: {
      inputPerMillion: 5,
      outputPerMillion: 25,
      cachedInputPerMillion: 0.5,
      cacheWritePerMillion: 6.25,
    },
  },
  {
    match: /opus-4[-.]1\b/i,
    price: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cachedInputPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    match: /opus-4(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cachedInputPerMillion: 1.5,
      cacheWritePerMillion: 18.75,
    },
  },
  {
    match: /sonnet-5[-.]5\b/i,
    price: {
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /sonnet-5(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /sonnet-4[-.][56]\b/i,
    price: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cachedInputPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    match: /sonnet-4(?![-.]\d{1,2}\b)/i,
    price: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cachedInputPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
  {
    match: /haiku-5[-.]5\b/i,
    price: {
      inputPerMillion: 0.1,
      outputPerMillion: 0.5,
      cachedInputPerMillion: 0.01,
      cacheWritePerMillion: 0.125,
    },
    longPrompt: {
      overTokens: 100_000,
      price: {
        inputPerMillion: 0.5,
        outputPerMillion: 2.5,
        cachedInputPerMillion: 0.05,
        cacheWritePerMillion: 0.625,
      },
    },
  },
  {
    match: /haiku-4[-.]5\b/i,
    price: {
      inputPerMillion: 1,
      outputPerMillion: 5,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 1.25,
    },
  },
  // A bare family name is the current generation of that family.
  {
    match: /\bfable\b(?!-\d)/i,
    price: {
      inputPerMillion: 8,
      outputPerMillion: 40,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 10,
    },
  },
  {
    match: /\bopus\b(?!-\d)/i,
    price: {
      inputPerMillion: 4,
      outputPerMillion: 20,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 5,
    },
  },
  {
    match: /\bsonnet\b(?!-\d)/i,
    price: {
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /\bhaiku\b(?!-\d)/i,
    price: {
      inputPerMillion: 0.1,
      outputPerMillion: 0.5,
      cachedInputPerMillion: 0.01,
      cacheWritePerMillion: 0.125,
    },
    longPrompt: {
      overTokens: 100_000,
      price: {
        inputPerMillion: 0.5,
        outputPerMillion: 2.5,
        cachedInputPerMillion: 0.05,
        cacheWritePerMillion: 0.625,
      },
    },
  },
  // OpenAI's Standard short-context (at most 272K tokens) rates, fetched 2026-12-11 from
  // https://developers.openai.com/api/docs/pricing, cache write at the 30-minute rate.
  {
    match: /gpt-6[-.]2[-.]astra\b/i,
    price: {
      inputPerMillion: 8,
      outputPerMillion: 40,
      cachedInputPerMillion: 0.4,
      cacheWritePerMillion: 10,
    },
  },
  {
    match: /gpt-6[-.]2[-.]sol\b/i,
    price: {
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /gpt-6[-.]1[-.]sol\b/i,
    price: {
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.1,
      cacheWritePerMillion: 2.5,
    },
  },
  {
    match: /gpt-6[-.]1[-.]terra\b/i,
    price: {
      inputPerMillion: 1,
      outputPerMillion: 5,
      cachedInputPerMillion: 0.05,
      cacheWritePerMillion: 1.25,
    },
  },
  {
    match: /gpt-6[-.]luna\b/i,
    price: {
      inputPerMillion: 0.1,
      outputPerMillion: 0.5,
      cachedInputPerMillion: 0.01,
      cacheWritePerMillion: 0.125,
    },
  },
  // Google's Paid Standard rates, fetched 2026-12-11 from
  // https://ai.google.dev/gemini-api/docs/pricing. Gemini 3.8 Flash is at this rate through
  // 2026-12-31 and doubles on 2027-01-01 according to that page.
  {
    match: /gemini-3[-.]8[-.]flash(?![-.]lite\b)/i,
    price: { inputPerMillion: 0.75, outputPerMillion: 3.75, cachedInputPerMillion: 0.075 },
  },
  {
    match: /gemini-4[-.]hydrogen\b/i,
    price: { inputPerMillion: 1.5, outputPerMillion: 7.5, cachedInputPerMillion: 0.075 },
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
  promptTokens = 0,
): ModelPrice {
  const custom = customPrices[model];
  if (custom !== undefined) return custom;
  if (providerKind === "replay" || isFreeRoute(model)) return ZERO_PRICE;
  return tablePrice(model, promptTokens) ?? ZERO_PRICE;
}

/**
 * The price for a model, or null when neither the owner nor the table has one. A free route is
 * priced at `$0`, so it is not listed as unpriced, unless the owner set a price for it.
 */
export function findModelPrice(
  model: string,
  providerKind: string,
  customPrices: Record<string, ModelPrice>,
  promptTokens = 0,
): ModelPrice | null {
  if (Object.hasOwn(customPrices, model)) return customPrices[model] ?? null;
  if (providerKind === "replay" || isFreeRoute(model)) return ZERO_PRICE;
  return tablePrice(model, promptTokens);
}

/** The first table entry matching the model, at its long-prompt price when the prompt is over. */
function tablePrice(model: string, promptTokens: number): ModelPrice | null {
  const entry = PRICE_TABLE.find((candidate) => candidate.match.test(model));
  if (entry === undefined) return null;
  if (entry.longPrompt !== undefined && promptTokens > entry.longPrompt.overTokens) {
    return entry.longPrompt.price;
  }
  return entry.price;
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
