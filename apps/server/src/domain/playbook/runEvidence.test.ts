import type { ReviewVerdict } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { collectEvidence, passedFirstTime } from "./runEvidence.js";

const run = aTeamRun();

function taskWith(overrides: Partial<ReviewVerdict>) {
  const verdict: ReviewVerdict = {
    id: "v-1",
    taskId: "alpha",
    round: 1,
    reviewer: { profileId: "codex", model: "gpt" },
    threadId: "th-review",
    independent: true,
    at: "2026-12-26T00:00:00.000Z",
    decision: "pass",
    score: 90,
    summary: "Looked",
    issues: [],
    ...overrides,
  };
  return aTeamTask({ runId: run.id, id: "alpha", reviewRound: 1, verdicts: [verdict] });
}

describe("passedFirstTime", () => {
  it("agrees with the review gate on a pass that carries a blocker", () => {
    const task = taskWith({ issues: [{ severity: "blocker", description: "Data loss." }] });
    expect(passedFirstTime(run, task)).toBe(false);
  });

  it("agrees with the review gate on a clean pass", () => {
    expect(passedFirstTime(run, taskWith({}))).toBe(true);
  });
});

describe("collectEvidence", () => {
  it("does not call a round that was sent back for its score a first-time pass", () => {
    const evidence = collectEvidence(run, [taskWith({ score: 50 })], "Demo");
    expect(evidence.tasks[0]?.firstReviewPassed).toBe(false);
  });
});
