import { describe, expect, it } from "vitest";

import { estimateCostUsd, findModelPrice, priceForModel } from "@/domain/usage/modelPricing.js";

const NO_CUSTOM_PRICES = {};

describe("priceForModel", () => {
  it("prices the Claude, Codex and Gemini families from the default table", () => {
    expect(priceForModel("opus", "claude", NO_CUSTOM_PRICES).inputPerMillion).toBe(15);
    expect(priceForModel("sonnet", "claude", NO_CUSTOM_PRICES).outputPerMillion).toBe(15);
    expect(priceForModel("haiku", "claude", NO_CUSTOM_PRICES).cachedInputPerMillion).toBe(0.08);
    expect(priceForModel("gpt-6.2-sol", "codex", NO_CUSTOM_PRICES).inputPerMillion).toBe(1.25);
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
      inputPerMillion: 3,
      outputPerMillion: 15,
      cachedInputPerMillion: 0.3,
    });
    expect(findModelPrice("gpt-6.2-sol", "codex", NO_CUSTOM_PRICES)?.inputPerMillion).toBe(1.25);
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

  it("leaves priceForModel returning a zero price for an unknown model", () => {
    expect(priceForModel("made-up-model-9", "acp", {})).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cachedInputPerMillion: 0,
    });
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

    expect(cost).toBeCloseTo((4_545 * 0.8 + 6_607 * 0.08 + 459 * 4) / 1_000_000, 10);
    expect(cost).toBeGreaterThan(
      estimateCostUsd({ inputTokens: 0, outputTokens: 459, cachedInputTokens: 6_607 }, haiku),
    );
  });
});
