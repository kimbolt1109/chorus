import type { ReviewVerdict } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { collectEvidence, failedOnBase, passedFirstTime } from "./runEvidence.js";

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

describe("a check that already failed on the base commit", () => {
  const failed = { command: "pnpm test", passed: false, tail: "1 failed" };
  const red = aTeamRun({ baseCheck: failed });
  const task = () => aTeamTask({ ...taskWith({}), checks: [{ ...failed, round: 1 }] });

  it("is told apart from a run that passed there, or never needed to look", () => {
    expect(failedOnBase(red)).toBe(true);
    expect(failedOnBase(run)).toBe(false);
    expect(failedOnBase(aTeamRun({ baseCheck: { ...failed, passed: true } }))).toBe(false);
  });

  it("scores nothing, so one broken test cannot retire every lesson", () => {
    expect(passedFirstTime(red, task())).toBeNull();
    expect(passedFirstTime(red, taskWith({ score: 10 }))).toBeNull();
  });

  it("is left out of the evidence a reflection reads, while the review stays in", () => {
    const [seen] = collectEvidence(red, [task()], "Demo").tasks;
    expect(seen?.check).toBeNull();
    expect(seen?.firstReviewPassed).toBe(true);
  });

  it("still counts a failure the base commit does not have", () => {
    const green = aTeamRun({ baseCheck: { ...failed, passed: true } });
    expect(passedFirstTime(green, task())).toBe(false);
    expect(collectEvidence(green, [task()], "Demo").tasks[0]?.check?.passed).toBe(false);
  });
});
