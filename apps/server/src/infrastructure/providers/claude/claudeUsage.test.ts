import { describe, expect, it } from "vitest";

import { assistantContextTokens, ClaudeTokenLedger, cliQuota, liveQuota } from "./claudeUsage.js";

const NOW = "2026-12-06T00:00:00.000Z";

describe("Claude quota and token reporting", () => {
  it("maps direct and scoped CLI windows and handles unavailable quota", () => {
    expect(
      cliQuota("profile", NOW, {
        rate_limits_available: false,
        rate_limits: { five_hour: { utilization: 10 } },
      }),
    ).toBeNull();
    expect(cliQuota("profile", NOW, { rate_limits: { five_hour: null } })).toBeNull();
    expect(
      cliQuota("profile", NOW, {
        rate_limits: {
          five_hour: { utilization: 8, resets_at: "2026-12-06T01:00:00.000Z" },
          seven_day_opus: { utilization: 4 },
          limits: [
            { kind: "session", percent: 8 },
            { kind: "weekly_all", percent: 15 },
            { kind: "weekly_scoped", percent: 3, scope: { model: { display_name: "Fable" } } },
          ],
        },
      })?.windows,
    ).toEqual([
      {
        id: "five_hour",
        label: "5-hour",
        usedPercent: 8,
        resetsAt: "2026-12-06T01:00:00.000Z",
        pool: null,
        minutes: 300,
      },
      {
        id: "seven_day_opus",
        label: "7-day Opus",
        usedPercent: 4,
        resetsAt: null,
        pool: "opus",
        minutes: 10_080,
      },
      {
        id: "seven_day",
        label: "7-day",
        usedPercent: 15,
        resetsAt: null,
        pool: null,
        minutes: 10_080,
      },
      {
        id: "seven_day_fable",
        label: "7-day Fable",
        usedPercent: 3,
        resetsAt: null,
        pool: "Fable",
        minutes: 10_080,
      },
    ]);
  });

  it("ties a week of one model family to that family, however it is reported", () => {
    const week = { utilization: 0.95 };
    const windows = [
      ...liveQuota("profile", NOW, {
        rateLimitType: "seven_day_sonnet",
        ...week,
        unifiedWindows: { seven_day_haiku: week, seven_day_oauth_apps: week, five_hour: week },
      })!.windows,
      ...cliQuota("profile", NOW, { rate_limits: { seven_day_fable: { utilization: 95 } } })!
        .windows,
    ];
    expect(windows.map(({ id, pool, minutes }) => [id, pool, minutes])).toEqual([
      ["seven_day_sonnet", "sonnet", 10_080],
      ["seven_day_haiku", "haiku", 10_080],
      ["seven_day_oauth_apps", null, 10_080],
      ["five_hour", null, 300],
      ["seven_day_fable", "fable", 10_080],
    ]);
  });

  it("converts live fractions to percentages and prefers the unified window when repeated", () => {
    expect(
      liveQuota("profile", NOW, {
        rateLimitType: "seven_day",
        utilization: 0.8,
        unifiedWindows: {
          seven_day: { utilization: 0.82, resetsAt: 1796659200 },
          five_hour: { utilization: 0.2 },
          invalid: { utilization: "0.5" },
        },
      }),
    ).toMatchObject({
      source: "live-event",
      windows: [
        { id: "seven_day", usedPercent: 82, resetsAt: new Date(1796659200 * 1000).toISOString() },
        { id: "five_hour", usedPercent: 20, resetsAt: null },
      ],
    });
  });

  it("uses the reported model deltas for totals and the last main call for context", () => {
    const ledger = new ClaudeTokenLedger();
    const modelUsage = { haiku: { inputTokens: 17, outputTokens: 9, contextWindow: 1000 } };
    const usage = {
      input_tokens: 5,
      output_tokens: 6,
      cache_read_input_tokens: 7,
      cache_creation_input_tokens: 8,
    };
    expect(ledger.read({}, "haiku")).toBeUndefined();
    const contextTokens = assistantContextTokens({
      input_tokens: 2,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 4,
      output_tokens: 999,
    });
    expect(
      ledger.read(
        {
          usage,
          modelUsage: { ...modelUsage, other: { inputTokens: 200, outputTokens: 99 } },
          model_usage_since_last_result: {
            haiku: { inputTokens: 17, outputTokens: 9, cacheReadInputTokens: 4 },
            sonnet: {
              inputTokens: 11,
              outputTokens: 4,
              cacheReadInputTokens: 2,
              cacheCreationInputTokens: 3,
            },
          },
        },
        "haiku[1m]",
        contextTokens,
      ),
    ).toEqual({
      inputTokens: 37,
      outputTokens: 13,
      cachedInputTokens: 6,
      contextTokens: 9,
      contextWindow: 1000,
    });
    expect(
      ledger.read(
        { modelUsage: { haiku: { inputTokens: 18, outputTokens: 11, contextWindow: 1000 } } },
        "haiku",
      ),
    ).toMatchObject({ inputTokens: 1, outputTokens: 2 });
    expect(
      ledger.read(
        {
          model_usage_since_last_result: {
            haiku: { inputTokens: 3, cacheCreationInputTokens: 4, cacheReadInputTokens: 5 },
          },
        },
        "haiku",
      ),
    ).toMatchObject({ inputTokens: 12, cachedInputTokens: 5 });
    expect(ledger.read({ usage, model_usage_since_last_result: {} }, "haiku")).toEqual({
      inputTokens: 20,
      outputTokens: 6,
      cachedInputTokens: 7,
    });
  });

  it("reports input tokens as fresh input plus cache writes plus cache reads", () => {
    const tokens = new ClaudeTokenLedger().read(
      {
        usage: {
          input_tokens: 4,
          output_tokens: 8,
          cache_read_input_tokens: 6287,
          cache_creation_input_tokens: 581,
        },
      },
      "haiku",
    );

    expect(tokens).toEqual({ inputTokens: 6872, outputTokens: 8, cachedInputTokens: 6287 });
    expect(tokens?.inputTokens).toBeGreaterThanOrEqual(tokens?.cachedInputTokens ?? 0);
  });
});
