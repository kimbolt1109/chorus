import { noChangeVerdict, type ReviewVerdict } from "@chorus/core";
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

describe("a check that already failed before the task", () => {
  const failed = { command: "pnpm test", passed: false, tail: "1 failed", round: 1 };
  const already = () =>
    aTeamTask({ ...taskWith({}), checks: [{ ...failed, alreadyFailing: true }] });
  // The run's base checks are red; only what a task's own check says about itself counts.
  const red = aTeamRun({
    baseChecks: [{ command: "pnpm test", passed: false, tail: "1 failed", commit: "c1" }],
  });

  it("scores nothing, so one broken test cannot retire every lesson", () => {
    expect(passedFirstTime(red, already())).toBeNull();
    const sentBack = aTeamTask({ ...taskWith({ score: 10 }), checks: already().checks });
    expect(passedFirstTime(red, sentBack)).toBeNull();
  });

  it("is left out of the evidence a reflection reads, while the review stays in", () => {
    const [seen] = collectEvidence(red, [already()], "Demo").tasks;
    expect(seen?.check).toBeNull();
    expect(seen?.firstReviewPassed).toBe(true);
  });

  it("still counts a failure of the task's own on a red base", () => {
    const task = aTeamTask({ ...taskWith({}), checks: [failed] });
    expect(passedFirstTime(red, task)).toBe(false);
    expect(collectEvidence(red, [task], "Demo").tasks[0]?.check?.passed).toBe(false);
  });

  it("scores a passing check as a pass on a red base", () => {
    const task = aTeamTask({ ...taskWith({}), checks: [{ ...failed, passed: true }] });
    expect(passedFirstTime(red, task)).toBe(true);
    expect(collectEvidence(red, [task], "Demo").tasks[0]?.check?.passed).toBe(true);
  });
});

describe("a run that wants no reviewers", () => {
  const unreviewed = aTeamRun({ options: { ...run.options, reviewersPerTask: 0 } });
  const checked = (passed: boolean) =>
    aTeamTask({
      runId: run.id,
      id: "alpha",
      checks: [{ command: "pnpm test", passed, tail: "", round: 1 }],
    });

  it("goes by Uriel's check alone", () => {
    expect(passedFirstTime(unreviewed, checked(true))).toBe(true);
    expect(passedFirstTime(unreviewed, checked(false))).toBe(false);
  });

  it("still fails an attempt that changed nothing", () => {
    const empty = noChangeVerdict({
      id: "none",
      taskId: "alpha",
      round: 1,
      threadId: "th-1",
      at: "2026-12-26T00:00:00.000Z",
    });
    const task = aTeamTask({ runId: run.id, id: "alpha", verdicts: [empty] });
    expect(passedFirstTime(unreviewed, task)).toBe(false);
  });
});
