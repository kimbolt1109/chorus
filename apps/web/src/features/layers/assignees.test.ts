import type { ModelScorecardEntry, ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { connectorSprite, describeAssignee, scorecardRows } from "./assignees";

const providers: ProviderEntry[] = createDemoData().shell.providers;

function entry(profileId: string, model: string, tasks: number, rate: number, score: number) {
  return {
    profileId,
    model,
    tasksCompleted: tasks,
    firstPassCount: Math.round(tasks * rate),
    firstPassRate: rate,
    averageScore: score,
    totalTurns: tasks * 3,
  } satisfies ModelScorecardEntry;
}

describe("connectorSprite", () => {
  it("keeps a sprite this build knows and falls back to custom for one it does not", () => {
    expect(connectorSprite("opencode")).toBe("opencode");
    expect(connectorSprite("brand-new-tool")).toBe("custom");
  });
});

describe("describeAssignee", () => {
  it("has nobody to describe before a model is assigned", () => {
    expect(describeAssignee(null, providers)).toBeNull();
  });

  it("names the model and its provider and draws the provider's sprite", () => {
    expect(describeAssignee({ profileId: "agy", model: "gemini-4-neon-high" }, providers)).toEqual({
      sprite: "agy",
      model: "gemini-4-neon-high",
      provider: "Antigravity",
    });
  });

  it("still names a model whose provider is gone", () => {
    expect(describeAssignee({ profileId: "qwen-local", model: "q-9" }, providers)).toEqual({
      sprite: "qwen",
      model: "q-9",
      provider: "qwen-local",
    });
  });
});

describe("scorecardRows", () => {
  const entries = [
    entry("claude", "opus-5.5", 41, 0.878, 91.2),
    entry("codex", "gpt-6.2-sol", 38, 0.816, 88.4),
    entry("claude", "sonnet-5.5", 57, 0.737, 85.1),
    entry("agy", "gemini-4-neon-high", 19, 0.684, 79),
    entry("claude", "haiku-5", 12, 0.5, 70.25),
    entry("codex", "gpt-6.2-mini", 8, 0.4, 61),
  ];

  it("keeps the server's order and stops at the top five", () => {
    const rows = scorecardRows(entries, providers);
    expect(rows.map((row) => row.model)).toEqual([
      "opus-5.5",
      "gpt-6.2-sol",
      "sonnet-5.5",
      "gemini-4-neon-high",
      "haiku-5",
    ]);
  });

  it("rounds the first-pass rate to a percent and the score to one decimal", () => {
    const [first, , , , fifth] = scorecardRows(entries, providers);
    expect(first).toMatchObject({ percent: 88, averageScore: "91.2", tasks: 41, sprite: "claude" });
    expect(fifth).toMatchObject({ percent: 50, averageScore: "70.3" });
  });

  it("returns fewer rows when there are fewer entries, and none for none", () => {
    expect(scorecardRows(entries.slice(0, 2), providers)).toHaveLength(2);
    expect(scorecardRows([], providers)).toEqual([]);
  });
});
