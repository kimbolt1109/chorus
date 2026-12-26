import { describe, expect, it } from "vitest";

import {
  AGY,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  reviewVerdict,
  routingTable,
  schedulerInput,
  SOL,
  teamOptions,
  teamTask,
} from "../team.fixtures.js";
import { decideReviewedTask, pickMergeAction, startReviewRound } from "./reviewSteps.js";
import { createSessionBudget } from "./sessionBudget.js";
import type { SchedulerInput } from "./teamActions.js";

const NO_ACTIVITY: SchedulerInput["active"] = {
  workers: {},
  reviewers: {},
  judges: {},
  merging: false,
};

describe("decideReviewedTask", () => {
  it("returns mark_task passed for a clean round", () => {
    const task = teamTask("a", "reviewed", { reviewRound: 1, verdicts: [reviewVerdict("a", 1)] });
    expect(decideReviewedTask(task, teamOptions())).toEqual({
      type: "mark_task",
      taskId: "a",
      status: "passed",
    });
  });

  it("returns send_back with the issues of a failed round", () => {
    const issue = { severity: "minor" as const, description: "Rename." };
    const task = teamTask("a", "reviewed", {
      reviewRound: 1,
      verdicts: [reviewVerdict("a", 1, { decision: "fail", issues: [issue] })],
    });
    expect(decideReviewedTask(task, teamOptions())).toEqual({
      type: "send_back",
      taskId: "a",
      issues: [issue],
    });
  });

  it("returns mark_task escalated once the round limit is reached", () => {
    const task = teamTask("a", "reviewed", {
      reviewRound: 3,
      verdicts: [reviewVerdict("a", 3, { decision: "fail" })],
    });
    expect(decideReviewedTask(task, teamOptions())).toMatchObject({
      type: "mark_task",
      status: "escalated",
    });
  });
});

describe("pickMergeAction", () => {
  it("returns merge_task for the first passed task in the list", () => {
    const tasks = [teamTask("a", "ready"), teamTask("b", "passed"), teamTask("c", "passed")];
    expect(pickMergeAction(tasks, NO_ACTIVITY)).toEqual({ type: "merge_task", taskId: "b" });
  });

  it("returns null when a merge is in progress", () => {
    const tasks = [teamTask("a", "passed")];
    expect(pickMergeAction(tasks, { ...NO_ACTIVITY, merging: true })).toBeNull();
    expect(pickMergeAction([teamTask("m", "merging"), ...tasks], NO_ACTIVITY)).toBeNull();
  });

  it("returns null when nothing has passed", () => {
    expect(pickMergeAction([teamTask("a", "merged")], NO_ACTIVITY)).toBeNull();
  });
});

describe("startReviewRound", () => {
  function budgetFor(
    tasks = [teamTask("a", "awaiting_review", { assignee: OPUS })],
    overrides: Parameters<typeof schedulerInput>[1] = {},
  ) {
    const input = schedulerInput(tasks, overrides);
    return { input, task: tasks[0]!, budget: createSessionBudget(input, tasks) };
  }

  it("returns start_reviews for the next round and reserves the reviewers", () => {
    const { input, task, budget } = budgetFor();
    expect(startReviewRound(task, input.run, budget)).toEqual({
      type: "start_reviews",
      taskId: "a",
      round: 1,
      reviewers: [
        { ref: SOL, independent: true },
        { ref: GEMINI, independent: true },
      ],
    });
    expect(budget.freeSlots).toBe(2);
    expect(budget.routing.activeSessions[AGY]).toBe(1);
  });

  function written(branchAuthors: string[], overrides: Parameters<typeof schedulerInput>[1] = {}) {
    const task = teamTask("a", "awaiting_review", { assignee: OPUS, branchAuthors });
    return budgetFor([task], overrides);
  }

  it("leaves out every provider that wrote part of the branch", () => {
    const { input, task, budget } = written([CODEX, CLAUDE]);
    expect(startReviewRound(task, input.run, budget)).toEqual({
      type: "start_reviews",
      taskId: "a",
      round: 1,
      reviewers: [{ ref: GEMINI, independent: true }],
    });
  });

  it("waits for a busy provider that wrote none of the branch", () => {
    const { input, task, budget } = written([CODEX, CLAUDE], {
      active: { reviewers: { [AGY]: 2 } },
    });
    expect(startReviewRound(task, input.run, budget)).toBeNull();
  });

  it("falls back to a writer of the branch, never the current author, when no other is left", () => {
    const { input, task, budget } = written([CODEX, AGY, CLAUDE]);
    expect(startReviewRound(task, input.run, budget)).toEqual({
      type: "start_reviews",
      taskId: "a",
      round: 1,
      reviewers: [
        { ref: SOL, independent: true },
        { ref: GEMINI, independent: true },
      ],
      sharedAuthorship: true,
    });
  });

  it("starts an empty round, and takes no slot, when no reviewers are wanted", () => {
    const { input, task, budget } = budgetFor(undefined, { options: { reviewersPerTask: 0 } });
    const free = budget.freeSlots;
    expect(startReviewRound(task, input.run, budget)).toEqual({
      type: "start_reviews",
      taskId: "a",
      round: 1,
      reviewers: [],
    });
    expect(budget.freeSlots).toBe(free);
  });

  it("returns null and reserves nothing when the round has to wait for slots", () => {
    const { input, task, budget } = budgetFor(undefined, {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(startReviewRound(task, input.run, budget)).toBeNull();
    expect(budget.freeSlots).toBe(1);
  });

  it("marks the budget as holding slots when the round has to wait for them", () => {
    const { input, task, budget } = budgetFor(undefined, {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    startReviewRound(task, input.run, budget);
    expect(budget.reviewWaitingForSlots).toBe(true);
  });

  it("leaves the budget free of a hold when the round starts", () => {
    const { input, task, budget } = budgetFor();
    startReviewRound(task, input.run, budget);
    expect(budget.reviewWaitingForSlots).toBe(false);
  });

  it("leaves the budget free of a hold when reviewers are merely busy", () => {
    const { input, task, budget } = budgetFor(undefined, {
      options: { maxParallel: 8, routing: routingTable({ reviewers: [SOL] }) },
      active: { reviewers: { [CODEX]: 2 } },
    });
    expect(startReviewRound(task, input.run, budget)).toBeNull();
    expect(budget.reviewWaitingForSlots).toBe(false);
  });
});
