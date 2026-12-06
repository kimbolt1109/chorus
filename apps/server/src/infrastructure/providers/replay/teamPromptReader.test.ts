import { describe, expect, it } from "vitest";

import { extractFirstLabel, extractGoal, extractTaskId } from "./teamPromptReader.js";

describe("extractGoal", () => {
  it("returns the goal section up to the first blank line", () => {
    const prompt = "Project: demo\nGoal:\nAdd retries\nto the client\n\nStep 1: explore";
    expect(extractGoal(prompt)).toBe("Add retries\nto the client");
  });

  it("returns the whole prompt when it states no goal", () => {
    expect(extractGoal("  just a message  ")).toBe("just a message");
  });
});

describe("extractTaskId", () => {
  it("reads the id from the task line of a worker prompt", () => {
    expect(
      extractTaskId("Intro\n\nTask add-retry-client: Add a retry client\nKind: implement."),
    ).toBe("add-retry-client");
  });

  it("returns null when no task line is present", () => {
    expect(extractTaskId("Fix the issues below.")).toBeNull();
  });

  it("ignores a task line with an id that is not a lowercase slug", () => {
    expect(extractTaskId("Task Bad_Id: Title")).toBeNull();
  });
});

describe("extractFirstLabel", () => {
  it("takes the first label from the valid-labels line", () => {
    expect(extractFirstLabel('Valid labels for "winner": claude-a, codex-b.')).toBe("claude-a");
  });

  it("falls back to the first candidate heading", () => {
    expect(extractFirstLabel("Candidate A\nresult\n\nCandidate B\nresult")).toBe("A");
  });

  it("returns null when the prompt offers no labels", () => {
    expect(extractFirstLabel("nothing to choose")).toBeNull();
  });
});
