import type { WorkflowRun } from "@chorus/core";
import { aWorkflowRun } from "@tests/support/entities.js";
import { describe, expect, it } from "vitest";

import {
  withRunFailed,
  withRunPaused,
  withRunResumed,
  withStepCompleted,
} from "@/domain/automation/workflowTransitions.js";
import { failureNote } from "@/domain/automation/workflowSteps.js";

const NOW = "2026-06-01T10:00:00.000Z";
const FAILURE = failureNote("Exit code 1");

function runWithSteps(...statuses: WorkflowRun["stepStates"][number]["status"][]): WorkflowRun {
  const template = aWorkflowRun().stepStates[0]!;
  return aWorkflowRun({
    stepStates: statuses.map((status, index) => ({ ...template, stepId: `step-${index}`, status })),
  });
}

describe("workflow run transitions", () => {
  it("moves to the next step and stays running while steps are left", () => {
    const run = withStepCompleted(
      runWithSteps("running", "pending"),
      { kind: "completed", output: "ok", threadId: "thread-1" },
      NOW,
    );

    expect(run).toMatchObject({ status: "running", stepIndex: 1 });
    expect(run.stepStates).toMatchObject([
      { status: "completed", output: "ok", threadId: "thread-1", endedAt: NOW },
      { status: "pending", endedAt: null },
    ]);
  });

  it("ends the run with its last step", () => {
    const run = withStepCompleted(
      runWithSteps("running"),
      { kind: "completed", output: "ok", threadId: null },
      NOW,
    );

    expect(run).toMatchObject({ status: "completed", stepIndex: 1, failure: null });
  });

  it("leaves a cancelled run as it is when its step ends later", () => {
    const cancelled = { ...runWithSteps("cancelled"), status: "cancelled" as const };

    expect(
      withStepCompleted(cancelled, { kind: "completed", output: "late", threadId: null }, NOW),
    ).toBe(cancelled);
  });

  it("fails and pauses the current step only, and never one that is done", () => {
    expect(withRunFailed(runWithSteps("running", "pending"), FAILURE, "log", NOW)).toMatchObject({
      status: "failed",
      failure: FAILURE,
      stepStates: [
        { status: "failed", output: "log", endedAt: NOW },
        { status: "pending", failure: null },
      ],
    });
    expect(withRunFailed(runWithSteps("completed"), FAILURE, null, NOW).stepStates).toMatchObject([
      { status: "completed", failure: null },
    ]);
    expect(withRunPaused(runWithSteps("running"), FAILURE, "thread-1")).toMatchObject({
      status: "paused",
      stepStates: [{ status: "paused", threadId: "thread-1" }],
    });
  });

  it("resumes from the step that was not done", () => {
    const paused = withRunPaused(runWithSteps("running", "pending"), FAILURE, "thread-1");

    expect(withRunResumed(paused)).toMatchObject({
      status: "running",
      failure: null,
      stepStates: [{ status: "pending", failure: null, threadId: "thread-1" }, {}],
    });
  });
});
