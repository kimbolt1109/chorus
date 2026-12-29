import {
  ProviderError,
  ValidationError,
  type Failure,
  type TeamRun,
  type TeamTask,
  type TeamTaskStatus,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamRun, aTeamTask } from "@tests/support/entities.js";

import { asFailed, causeOf, needsNewPlan, OWN_FAULT, UNKNOWN_CAUSE } from "./failedRuns.js";

const PLAN = { summary: "One", risks: [], tasks: [aTeamTask().planned] };
const tasks = (...statuses: TeamTaskStatus[]): TeamTask[] =>
  statuses.map((status, index) => aTeamTask({ id: `task-${index}`, status }));
const failedIn = (status: TeamRun["status"], plan: TeamRun["plan"] = PLAN): TeamRun =>
  asFailed(aTeamRun({ status, plan }), "boom", UNKNOWN_CAUSE);

describe("asFailed", () => {
  it("notes the reason, cut to what is stored, and what the run was doing", () => {
    const run = asFailed(aTeamRun({ status: "integrating" }), "x".repeat(5000), OWN_FAULT);

    expect(run).toMatchObject({ status: "failed", failedWhile: "integrating" });
    expect(run.failure).toEqual({ ...OWN_FAULT, message: "x".repeat(4096) });
  });

  it("keeps what is known about the cause, in the run's own words", () => {
    const limit: Failure = {
      class: "usage_limit",
      message: "limit",
      code: "rate_limit",
      retryable: false,
      resetsAt: "2026-12-28T18:00:00.000Z",
    };
    const run = asFailed(aTeamRun(), "Planning failed", causeOf(new ProviderError(limit)));

    expect(run.failure).toEqual({ ...limit, message: "Planning failed" });
  });
});

describe("causeOf", () => {
  it("blames a provider only when the error came from one", () => {
    expect(causeOf(new ValidationError("no such branch"))).toMatchObject({
      class: "validation_error",
      retryable: false,
    });
    for (const error of [new Error("git timed out"), "gone", undefined]) {
      expect(causeOf(error)).toMatchObject({ class: "unknown", retryable: true });
    }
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
