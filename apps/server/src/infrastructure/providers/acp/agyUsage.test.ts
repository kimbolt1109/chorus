import { ProviderError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  agyPoolForModel,
  classifyAgyReply,
  parseAgyUsage,
  parseGoDuration,
} from "@/infrastructure/providers/acp/agyUsage.js";

const NOW = "2026-12-05T20:00:00.000Z";

function usageJson(groups: unknown[]): string {
  return JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } });
}

describe("parseAgyUsage", () => {
  const stdout = usageJson([
    {
      name: "Gemini Models",
      buckets: [
        {
          id: "gemini-weekly",
          window: "weekly",
          remaining_fraction: 0.25,
          reset_time: "2026-12-08T12:42:46Z",
        },
        { id: "gemini-5h", window: "5h", disabled: true, remaining_fraction: 0.99 },
      ],
    },
    {
      name: "Claude and GPT models",
      buckets: [
        { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
        { id: "3p-weekly", name: "Weekly", remaining_fraction: 0.5, reset_time: "garbage" },
        { id: "broken" },
      ],
    },
  ]);

  it("maps each enabled bucket to a window with used percent from the remaining fraction", () => {
    expect(parseAgyUsage(stdout, "agy-main", NOW)).toEqual({
      profileId: "agy-main",
      readAt: NOW,
      source: "cli-call",
      windows: [
        {
          id: "gemini-weekly",
          label: "Gemini Models weekly limit",
          usedPercent: 75,
          resetsAt: "2026-12-08T12:42:46.000Z",
          pool: "gemini",
          minutes: 10_080,
        },
        {
          id: "3p-5h",
          label: "Claude and GPT models 5-hour limit",
          usedPercent: 0,
          resetsAt: null,
          pool: "3p",
          minutes: 300,
        },
        {
          id: "3p-weekly",
          label: "Claude and GPT models Weekly",
          usedPercent: 50,
          resetsAt: null,
          pool: "3p",
        },
      ],
    });
  });

  it("clamps a fraction outside 0..1 into 0..100 percent", () => {
    const wide = usageJson([
      {
        name: "G",
        buckets: [
          { id: "a-b", remaining_fraction: -0.5 },
          { id: "c-d", remaining_fraction: 3 },
        ],
      },
    ]);
    expect(parseAgyUsage(wide, "p", NOW).windows.map((window) => window.usedPercent)).toEqual([
      100, 0,
    ]);
  });

  it("reads the JSON even when a line of text comes before it", () => {
    expect(parseAgyUsage(`progress...\n${stdout}`, "p", NOW).windows).toHaveLength(3);
  });

  it.each(["", "not json", "{}", `{"command":{"data":{"groups":"x"}}}`, "{broken"])(
    "fails with a ProviderError for the output %j",
    (text) => {
      expect(() => parseAgyUsage(text, "p", NOW)).toThrow(ProviderError);
    },
  );
});

describe("agyPoolForModel", () => {
  it("sorts models into the Gemini pool and the Claude and GPT pool", () => {
    expect(agyPoolForModel("gemini-4-neon")).toBe("gemini");
    expect(agyPoolForModel("claude-sonnet-5-5")).toBe("3p");
    expect(agyPoolForModel("gpt-oss-120b")).toBe("3p");
    expect(agyPoolForModel("orchestrator")).toBeNull();
    expect(agyPoolForModel(null)).toBeNull();
  });
});

describe("parseGoDuration", () => {
  it("adds up the parts of a Go duration", () => {
    expect(parseGoDuration("68h37m54s")).toBe(((68 * 60 + 37) * 60 + 54) * 1000);
    expect(parseGoDuration("1.5s")).toBe(1500);
    expect(parseGoDuration("250ms")).toBe(250);
    expect(parseGoDuration("1m500ms")).toBe(60_500);
  });

  it("rejects text that is not wholly a duration", () => {
    expect(parseGoDuration("")).toBeNull();
    expect(parseGoDuration("5 hours")).toBeNull();
    expect(parseGoDuration("5h soon")).toBeNull();
  });
});

describe("classifyAgyReply", () => {
  const reply = (overrides: Partial<Parameters<typeof classifyAgyReply>[0]> = {}) => ({
    text: "",
    stopReason: "end_turn",
    toolCallCount: 0,
    model: "gemini-4-neon",
    now: NOW,
    ...overrides,
  });
  const QUOTA =
    "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 68h37m54s.\n";

  it("turns the in-band quota message into a retryable usage_limit with its reset time", () => {
    const result = classifyAgyReply(reply({ text: QUOTA }));
    expect(result?.failure).toMatchObject({
      class: "usage_limit",
      retryable: true,
      resetsAt: new Date(Date.parse(NOW) + ((68 * 60 + 37) * 60 + 54) * 1000).toISOString(),
    });
    expect(result?.failure.message).toContain("Individual quota reached");
    expect(result?.window).toEqual({
      id: "gemini-reported",
      label: "Individual quota",
      usedPercent: 100,
      resetsAt: result?.failure.resetsAt,
      pool: "gemini",
    });
  });

  it("still reports a usage limit when the message has no readable reset time", () => {
    const result = classifyAgyReply(reply({ text: "Individual quota reached." }));
    expect(result?.failure.class).toBe("usage_limit");
    expect(result?.failure.resetsAt).toBeUndefined();
    expect(result?.window?.resetsAt).toBeNull();
  });

  it("treats a refusal or RESOURCE_EXHAUSTED stopReason as a quota failure", () => {
    expect(classifyAgyReply(reply({ stopReason: "refusal" }))?.failure).toMatchObject({
      class: "usage_limit",
      retryable: true,
    });
    expect(classifyAgyReply(reply({ stopReason: "RESOURCE_EXHAUSTED" }))?.failure).toMatchObject({
      class: "usage_limit",
      retryable: true,
    });
  });

  it("does not classify assistant prose mentioning RESOURCE_EXHAUSTED as a usage limit", () => {
    expect(classifyAgyReply(reply({ text: "429 RESOURCE_EXHAUSTED" }))).toBeNull();
    expect(
      classifyAgyReply(
        reply({ text: "RESOURCE_EXHAUSTED is the gRPC status code for rate limiting." }),
      ),
    ).toBeNull();
  });

  it("leaves ordinary replies alone, including long ones and ones after tool calls", () => {
    expect(classifyAgyReply(reply({ text: "PONG" }))).toBeNull();
    expect(classifyAgyReply(reply({ text: "" }))).toBeNull();
    expect(classifyAgyReply(reply({ text: QUOTA, toolCallCount: 1 }))).toBeNull();
    expect(classifyAgyReply(reply({ text: `${QUOTA}${"x".repeat(700)}` }))).toBeNull();
  });

  it("has no pool for a model it cannot place", () => {
    const result = classifyAgyReply(reply({ text: QUOTA, model: null }));
    expect(result?.window).toMatchObject({ id: "agy-reported", pool: null });
  });
});
