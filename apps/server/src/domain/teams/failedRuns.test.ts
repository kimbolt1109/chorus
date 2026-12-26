import type { TeamRun, TeamTask, TeamTaskStatus } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { asFailed, needsNewPlan } from "./failedRuns.js";

const PLAN = { summary: "One", risks: [], tasks: [aTeamTask().planned] };
const tasks = (...statuses: TeamTaskStatus[]): TeamTask[] =>
  statuses.map((status, index) => aTeamTask({ id: `task-${index}`, status }));
const failedIn = (status: TeamRun["status"], plan: TeamRun["plan"] = PLAN): TeamRun =>
  asFailed(aTeamRun({ status, plan }), "boom");

describe("asFailed", () => {
  it("notes the reason, cut to what is stored, and what the run was doing", () => {
    const run = asFailed(aTeamRun({ status: "integrating" }), "x".repeat(5000));

    expect(run).toMatchObject({ status: "failed", failedWhile: "integrating" });
    expect(run.failure?.message).toHaveLength(4096);
  });
});

describe("needsNewPlan", () => {
  it("is so without a plan, and after a plan that could not be made", () => {
    expect(needsNewPlan(failedIn("planning", null), [], false)).toBe(true);
    expect(needsNewPlan(failedIn("planning"), tasks("pending"), false)).toBe(true);
  });

  it("is not so while the plan has something left to do or to finish", () => {
    expect(needsNewPlan(failedIn("running"), tasks("merged", "running"), true)).toBe(false);
    expect(needsNewPlan(failedIn("running"), tasks("pending"), false)).toBe(false);
    expect(needsNewPlan(failedIn("integrating"), tasks("merged", "skipped"), true)).toBe(false);
  });

  it("is so when every task ended and nothing is merged, by this plan or an earlier one", () => {
    expect(needsNewPlan(failedIn("running"), tasks("skipped", "failed"), false)).toBe(true);
    expect(needsNewPlan(failedIn("running"), tasks("skipped", "failed"), true)).toBe(false);
  });

  it("asks again about a plan nobody began when an older build did not say where it failed", () => {
    const older = { ...failedIn("running"), failedWhile: undefined };

    expect(needsNewPlan(older, tasks("pending", "pending"), false)).toBe(true);
    expect(needsNewPlan(older, tasks("merged", "pending"), true)).toBe(false);
  });
});
