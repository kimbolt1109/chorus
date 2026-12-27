import { describe, expect, it } from "vitest";

import { exhaustedReset, mergeRateLimits, quotaSnapshot, turnTokens } from "./codexUsage.js";

const now = "2026-12-05T15:00:00.000Z";

describe("Codex usage conversion", () => {
  it("uses main allowances and retains earlier fields across partial notifications", () => {
    const first = mergeRateLimits({
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1796491727 },
        secondary: { usedPercent: 100, resetsAt: 1796901532 },
      },
    });
    expect(
      mergeRateLimits({ rateLimits: { limitId: "other", primary: { usedPercent: 84 } } }, first),
    ).toBeUndefined();
    const next = mergeRateLimits(
      { rateLimits: { limitId: "codex", primary: { usedPercent: 100 } } },
      first,
    );
    const snapshot = quotaSnapshot(next!, "codex", now, "live-event");
    expect(snapshot).toMatchObject({
      profileId: "codex",
      readAt: now,
      source: "live-event",
      windows: [
        { id: "five_hour", usedPercent: 100, resetsAt: "2026-12-05T17:28:47.000Z", minutes: 300 },
        { id: "weekly", usedPercent: 100, resetsAt: "2026-12-10T11:18:52.000Z", minutes: 10_080 },
      ],
    });
    expect(exhaustedReset(snapshot)).toBe("2026-12-10T11:18:52.000Z");
  });

  it("uses the alternate main quota entry and returns null without a reported allowance", () => {
    const limits = mergeRateLimits({
      rateLimitsByLimitId: { codex: { primary: { usedPercent: 20, windowDurationMins: 120 } } },
    });
    const snapshot = quotaSnapshot(limits!, "codex", now, "cli-call");
    expect(snapshot?.windows).toEqual([
      {
        id: "five_hour",
        label: "120-minute",
        usedPercent: 20,
        resetsAt: null,
        pool: null,
        minutes: 120,
      },
    ]);
    expect(exhaustedReset(snapshot)).toBeUndefined();
    expect(quotaSnapshot({ primary: null, secondary: null }, "codex", now, "cli-call")).toBeNull();
  });

  it("clamps over-limit windows without losing their reset or the other window", () => {
    const limits = mergeRateLimits({
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 105.5, resetsAt: 1796491727 },
        secondary: { usedPercent: 24 },
      },
    });
    const snapshot = quotaSnapshot(limits!, "codex", now, "live-event");
    expect(snapshot?.windows).toMatchObject([
      { id: "five_hour", usedPercent: 100, resetsAt: "2026-12-05T17:28:47.000Z" },
      { id: "weekly", usedPercent: 24 },
    ]);
    expect(exhaustedReset(snapshot)).toBe("2026-12-05T17:28:47.000Z");
  });

  it("adds the latest request's token counts while tracking context separately", () => {
    const first = turnTokens({
      total: { inputTokens: 1000, outputTokens: 98 },
      last: { inputTokens: 12, outputTokens: 4, cachedInputTokens: 6, totalTokens: 16 },
      modelContextWindow: 250,
    });
    expect(
      turnTokens(
        { last: { inputTokens: 17, outputTokens: 9, cachedInputTokens: 10, totalTokens: 26 } },
        first,
      ),
    ).toEqual({
      inputTokens: 29,
      outputTokens: 13,
      cachedInputTokens: 16,
      contextTokens: 26,
      contextWindow: 250,
    });
    expect(turnTokens({ last: { inputTokens: -1, outputTokens: 0 } })).toBeUndefined();
  });
});
