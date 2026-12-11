import { describe, expect, it } from "vitest";

import { estimateCostUsd, findModelPrice, priceForModel } from "@/domain/usage/modelPricing.js";
import { valueStep, type TokenCounts } from "@/domain/usage/usageStepValue.js";

const NO_CUSTOM_PRICES = {};

describe("priceForModel", () => {
  it("prices the Claude, Codex and Gemini families from the default table", () => {
    expect(priceForModel("opus", "claude", NO_CUSTOM_PRICES).inputPerMillion).toBe(4);
    expect(priceForModel("sonnet", "claude", NO_CUSTOM_PRICES).outputPerMillion).toBe(10);
    expect(priceForModel("haiku", "claude", NO_CUSTOM_PRICES).cachedInputPerMillion).toBe(0.01);
    expect(priceForModel("gpt-6.2-sol", "codex", NO_CUSTOM_PRICES).inputPerMillion).toBe(2);
    expect(priceForModel("gemini-4-neon-high", "acp", NO_CUSTOM_PRICES).outputPerMillion).toBe(10);
  });

  it("prices replay at zero and leaves an unknown model unpriced", () => {
    expect(priceForModel("replay-fast", "replay", NO_CUSTOM_PRICES)).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cachedInputPerMillion: 0,
    });
    expect(priceForModel("mystery", "claude", NO_CUSTOM_PRICES).inputPerMillion).toBe(0);
  });

  it("lets a custom price per model override the default table", () => {
    const price = priceForModel("opus", "claude", {
      opus: { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 },
    });

    expect(price).toEqual({ inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 });
  });
});

describe("findModelPrice", () => {
  it("returns the owner's custom price first", () => {
    const custom = { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 };

    expect(findModelPrice("opus", "claude", { opus: custom })).toEqual(custom);
  });

  it("returns the table's price for a known model", () => {
    expect(findModelPrice("claude-sonnet-5", "claude", NO_CUSTOM_PRICES)).toEqual({
      inputPerMillion: 2,
      outputPerMillion: 10,
      cachedInputPerMillion: 0.2,
      cacheWritePerMillion: 2.5,
    });
    expect(findModelPrice("gpt-6.2-sol", "codex", NO_CUSTOM_PRICES)?.inputPerMillion).toBe(2);
  });

  it("returns null for a model nobody has a price for", () => {
    expect(findModelPrice("made-up-model-9", "acp", {})).toBeNull();
    expect(findModelPrice("unknown", "claude", {})).toBeNull();
  });

  it("does not mistake an inherited object key for a custom price", () => {
    expect(findModelPrice("constructor", "acp", {})).toBeNull();
    expect(findModelPrice("toString", "acp", {})).toBeNull();
  });

  it("keeps the replay provider free instead of unpriced", () => {
    expect(findModelPrice("replay-fast", "replay", {})).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cachedInputPerMillion: 0,
    });
  });

  it.each([
    "muse-spark-1.3-contributor-free",
    "mimo-v2.6-flash-free",
    "opencode-go/muse-ember-1.1-free",
    "x/y-free",
    "Muse-Ember-FREE",
  ])("prices the free route %s at zero for every kind, so it is not unpriced", (model) => {
    expect(findModelPrice(model, "acp", {})).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cachedInputPerMillion: 0,
    });
    expect(priceForModel(model, "acp", {})).toEqual(findModelPrice(model, "acp", {}));
  });

  it("prices a free route at zero even when its name matches a family of the table", () => {
    expect(findModelPrice("opencode/gpt-oss-free", "acp", {})?.inputPerMillion).toBe(0);
    expect(findModelPrice("claude-sonnet-free", "claude", {})?.outputPerMillion).toBe(0);
  });

  it("lets a custom price win over a free route", () => {
    const custom = { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 };

    expect(findModelPrice("muse-ember-1.1-free", "acp", { "muse-ember-1.1-free": custom })).toEqual(
      custom,
    );
    expect(priceForModel("muse-ember-1.1-free", "acp", { "muse-ember-1.1-free": custom })).toEqual(
      custom,
    );
  });

  it.each([
    "freedom-model-9",
    "x-free-tier",
    "free",
    "freebird",
    "muse-free-2",
    "x/free-v2",
    "model-freezer",
    "x-free ",
  ])("leaves %s unpriced, because its id does not end in -free", (model) => {
    expect(findModelPrice(model, "acp", {})).toBeNull();
  });

  it("leaves priceForModel returning a zero price for an unknown model", () => {
    expect(priceForModel("made-up-model-9", "acp", {})).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cachedInputPerMillion: 0,
    });
  });
});

describe("the Claude Fable models", () => {
  const MILLION_IN_AND_OUT: TokenCounts = {
    input: 1_000_000,
    output: 1_000_000,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  };

  it.each([
    ["claude-fable-5-2", { in: 8, out: 40, read: 0.2, write: 10 }],
    ["claude-fable-5-1", { in: 10, out: 50, read: 0.25, write: 12.5 }],
    ["claude-fable-5", { in: 10, out: 50, read: 1, write: 12.5 }],
  ])("prices %s at its published rates", (model, rate) => {
    expect(findModelPrice(model, "claude", NO_CUSTOM_PRICES)).toEqual({
      inputPerMillion: rate.in,
      outputPerMillion: rate.out,
      cachedInputPerMillion: rate.read,
      cacheWritePerMillion: rate.write,
    });
  });

  it("values a million input and a million output tokens of Fable 5.2 at the sum of its two rates", () => {
    const unpriced = new Set<string>();
    const price = findModelPrice("claude-fable-5-2", "claude", NO_CUSTOM_PRICES);
    const step = valueStep(
      MILLION_IN_AND_OUT,
      "claude-fable-5-2",
      "claude_code",
      null,
      NO_CUSTOM_PRICES,
      unpriced,
    );

    expect(price).not.toBeNull();
    expect(step.valueUsd).toBe((price?.inputPerMillion ?? NaN) + (price?.outputPerMillion ?? NaN));
    expect(step.valueUsd).toBe(48);
  });

  it("bills cache writes at the cache-write rate and cache reads at the read rate", () => {
    const step = valueStep(
      { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 1_000_000, reasoning: 0 },
      "claude-fable-5-2",
      "claude_code",
      null,
      NO_CUSTOM_PRICES,
      new Set<string>(),
    );

    expect(step.valueUsd).toBeCloseTo(0.2 + 10, 10);
  });

  it("lists neither Fable model as unpriced", () => {
    const unpriced = new Set<string>();
    for (const model of ["claude-fable-5", "claude-fable-5-2"]) {
      const step = valueStep(MILLION_IN_AND_OUT, model, "claude_code", null, {}, unpriced);
      expect(step.valueUsd).toBeGreaterThan(0);
    }

    expect([...unpriced]).toEqual([]);
  });

  it("lets a custom price for Fable 5.2 win over the table", () => {
    const custom = { inputPerMillion: 1, outputPerMillion: 2, cachedInputPerMillion: 0.5 };
    const step = valueStep(
      MILLION_IN_AND_OUT,
      "claude-fable-5-2",
      "claude_code",
      null,
      { "claude-fable-5-2": custom },
      new Set<string>(),
    );

    expect(findModelPrice("claude-fable-5-2", "claude", { "claude-fable-5-2": custom })).toEqual(
      custom,
    );
    expect(step.valueUsd).toBe(3);
  });

  it("does not read a longer number after 5.1 or 5.2 as that release", () => {
    for (const id of ["claude-fable-5-12", "claude-fable-5-10", "claude-fable-5-21"]) {
      expect(findModelPrice(id, "claude", NO_CUSTOM_PRICES)).toBeNull();
    }
    expect(findModelPrice("claude-fable-5-20261101", "claude", NO_CUSTOM_PRICES)).toEqual(
      findModelPrice("claude-fable-5", "claude", NO_CUSTOM_PRICES),
    );
  });

  it("leaves a later Fable release unpriced instead of pricing it as Fable 5", () => {
    expect(findModelPrice("claude-fable-5-3", "claude", NO_CUSTOM_PRICES)).toBeNull();
    expect(findModelPrice("claude-fable-6", "claude", NO_CUSTOM_PRICES)).toBeNull();
  });
});

describe("the Claude models at the 2026-12-11 list prices", () => {
  function expectPrice(
    model: string,
    rate: { in: number; out: number; read: number; write: number },
    promptTokens = 0,
  ) {
    expect(findModelPrice(model, "claude", NO_CUSTOM_PRICES, promptTokens)).toEqual({
      inputPerMillion: rate.in,
      outputPerMillion: rate.out,
      cachedInputPerMillion: rate.read,
      cacheWritePerMillion: rate.write,
    });
    expect(priceForModel(model, "claude", NO_CUSTOM_PRICES, promptTokens)).toEqual({
      inputPerMillion: rate.in,
      outputPerMillion: rate.out,
      cachedInputPerMillion: rate.read,
      cacheWritePerMillion: rate.write,
    });
  }

  it.each([
    "claude-opus-5-5",
    "claude-opus-5-5-20261001",
    "anthropic/claude-opus-5-5",
    "anthropic/claude-opus-5.5",
    "opus",
    "opus[1m]",
  ])("prices %s as Opus 5.5", (model) => {
    expectPrice(model, { in: 4, out: 20, read: 0.2, write: 5 });
  });

  it.each([
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-opus-4-5-20251101",
  ])("prices %s as Opus 5 / 4.5-4.8", (model) => {
    expectPrice(model, { in: 5, out: 25, read: 0.5, write: 6.25 });
  });

  it.each(["claude-opus-4-1-20250805", "claude-opus-4-20250514"])(
    "prices %s as Opus 4.1 / 4",
    (model) => {
      expectPrice(model, { in: 15, out: 75, read: 1.5, write: 18.75 });
    },
  );

  it.each(["claude-sonnet-5-5", "sonnet"])("prices %s as Sonnet 5.5", (model) => {
    expectPrice(model, { in: 2, out: 10, read: 0.1, write: 2.5 });
  });

  it("prices Sonnet 5 at its own cache-read rate", () => {
    expectPrice("claude-sonnet-5", { in: 2, out: 10, read: 0.2, write: 2.5 });
  });

  it.each(["claude-sonnet-4-6", "claude-sonnet-4-5"])("prices %s as Sonnet 4.5 / 4.6", (model) => {
    expectPrice(model, { in: 3, out: 15, read: 0.3, write: 3.75 });
  });

  it("prices Haiku 4.5 at its own rates", () => {
    expectPrice("claude-haiku-4-5", { in: 1, out: 5, read: 0.1, write: 1.25 });
  });

  it.each(["claude-mythos-5-2", "fable"])("prices %s as Fable 5.2", (model) => {
    expectPrice(model, { in: 8, out: 40, read: 0.2, write: 10 });
    expect(findModelPrice(model, "claude", NO_CUSTOM_PRICES)).toEqual(
      findModelPrice("claude-fable-5-2", "claude", NO_CUSTOM_PRICES),
    );
  });

  it("prices Haiku 5.5 at the higher tier only when the prompt is over 100,000 tokens", () => {
    for (const model of ["claude-haiku-5-5", "haiku"]) {
      expectPrice(model, { in: 0.1, out: 0.5, read: 0.01, write: 0.125 }, 100_000);
      expectPrice(model, { in: 0.5, out: 2.5, read: 0.05, write: 0.625 }, 100_001);
    }
  });

  it.each(["claude-opus-6", "claude-opus-5-6", "claude-sonnet-6", "claude-3-5-haiku-20241022"])(
    "leaves %s unpriced instead of pricing it as a neighbouring version",
    (model) => {
      expect(findModelPrice(model, "claude", NO_CUSTOM_PRICES)).toBeNull();
    },
  );

  it("returns a custom Haiku 5.5 price unchanged at any prompt size", () => {
    const custom = { inputPerMillion: 9, outputPerMillion: 9, cachedInputPerMillion: 9 };
    expect(
      findModelPrice("claude-haiku-5-5", "claude", { "claude-haiku-5-5": custom }, 200_000),
    ).toEqual(custom);
    expect(
      priceForModel("claude-haiku-5-5", "claude", { "claude-haiku-5-5": custom }, 200_000),
    ).toEqual(custom);
  });

  it("values a Haiku 5.5 step by its whole prompt, cache reads included", () => {
    const step = valueStep(
      { input: 1_000, output: 200, cacheRead: 99_500, cacheWrite: 0, reasoning: 0 },
      "claude-haiku-5-5",
      "claude_code",
      null,
      NO_CUSTOM_PRICES,
      new Set<string>(),
    );

    expect(step.valueUsd).toBeCloseTo((1_000 * 0.5 + 99_500 * 0.05 + 200 * 2.5) / 1_000_000, 12);
  });
});

describe("the GPT and Gemini models on the vendors' own price pages", () => {
  // OpenAI's Standard short-context rates, fetched 2026-12-11 from
  // https://developers.openai.com/api/docs/pricing (cache write at the 30-minute rate).
  it.each([
    [
      "gpt-6.2-astra",
      {
        inputPerMillion: 8,
        outputPerMillion: 40,
        cachedInputPerMillion: 0.4,
        cacheWritePerMillion: 10,
      },
    ],
    [
      "gpt-6.2-sol",
      {
        inputPerMillion: 2,
        outputPerMillion: 10,
        cachedInputPerMillion: 0.1,
        cacheWritePerMillion: 2.5,
      },
    ],
    [
      "gpt-6.1-sol",
      {
        inputPerMillion: 2,
        outputPerMillion: 10,
        cachedInputPerMillion: 0.1,
        cacheWritePerMillion: 2.5,
      },
    ],
    [
      "gpt-6-1-sol",
      {
        inputPerMillion: 2,
        outputPerMillion: 10,
        cachedInputPerMillion: 0.1,
        cacheWritePerMillion: 2.5,
      },
    ],
    [
      "gpt-6.1-terra",
      {
        inputPerMillion: 1,
        outputPerMillion: 5,
        cachedInputPerMillion: 0.05,
        cacheWritePerMillion: 1.25,
      },
    ],
    [
      "gpt-6-1-terra",
      {
        inputPerMillion: 1,
        outputPerMillion: 5,
        cachedInputPerMillion: 0.05,
        cacheWritePerMillion: 1.25,
      },
    ],
    [
      "gpt-6-luna",
      {
        inputPerMillion: 0.1,
        outputPerMillion: 0.5,
        cachedInputPerMillion: 0.01,
        cacheWritePerMillion: 0.125,
      },
    ],
  ])("prices %s at OpenAI's published Standard rate", (model, price) => {
    expect(findModelPrice(model, "codex", NO_CUSTOM_PRICES)).toEqual(price);
  });

  // Google's Paid Standard rates, fetched 2026-12-11 from
  // https://ai.google.dev/gemini-api/docs/pricing (3.8 Flash at its rate through 2026-12-31).
  it.each([
    [
      "gemini-3.8-flash",
      { inputPerMillion: 0.75, outputPerMillion: 3.75, cachedInputPerMillion: 0.075 },
    ],
    [
      "gemini-3-8-flash",
      { inputPerMillion: 0.75, outputPerMillion: 3.75, cachedInputPerMillion: 0.075 },
    ],
    [
      "gemini-4-hydrogen",
      { inputPerMillion: 1.5, outputPerMillion: 7.5, cachedInputPerMillion: 0.075 },
    ],
  ])("prices %s at Google's published rate", (model, price) => {
    expect(findModelPrice(model, "acp", NO_CUSTOM_PRICES)).toEqual(price);
  });
});

describe("estimateCostUsd", () => {
  it("bills cached input at the cache rate instead of counting it twice", () => {
    const cost = estimateCostUsd(
      { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 400_000 },
      { inputPerMillion: 3, outputPerMillion: 15, cachedInputPerMillion: 0.3 },
    );

    expect(cost).toBeCloseTo(0.6 * 3 + 0.4 * 0.3, 10);
  });

  it("adds the output tokens at the output rate", () => {
    const cost = estimateCostUsd(
      { inputTokens: 0, outputTokens: 1_000_000, cachedInputTokens: 0 },
      { inputPerMillion: 3, outputPerMillion: 15, cachedInputPerMillion: 0.3 },
    );

    expect(cost).toBeCloseTo(15, 10);
  });

  it("never bills a negative number of fresh input tokens", () => {
    const cost = estimateCostUsd(
      { inputTokens: 100, outputTokens: 0, cachedInputTokens: 500 },
      { inputPerMillion: 3, outputPerMillion: 15, cachedInputPerMillion: 0.3 },
    );

    expect(cost).toBeCloseTo(0.00015, 10);
  });

  it("bills fresh input for a Claude-shaped turn whose input tokens include the cache reads", () => {
    // 1211 fresh + 3334 cache writes + 6607 cache reads, as ClaudeTokenLedger reports them.
    const haiku = priceForModel("claude-haiku-5-5", "claude", NO_CUSTOM_PRICES);
    const cost = estimateCostUsd(
      { inputTokens: 11_152, outputTokens: 459, cachedInputTokens: 6_607 },
      haiku,
    );

    expect(cost).toBeCloseTo((4_545 * 0.1 + 6_607 * 0.01 + 459 * 0.5) / 1_000_000, 10);
    expect(cost).toBeGreaterThan(
      estimateCostUsd({ inputTokens: 0, outputTokens: 459, cachedInputTokens: 6_607 }, haiku),
    );
  });
});
