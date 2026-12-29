import type { WorkflowRun, WorkflowStepState } from "@chorus/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { WorkflowsTab } from "./WorkflowsTab";

const AT = "2026-12-26T02:00:00.000Z";
const FAILURE = {
  class: "unknown" as const,
  message: 'Command "pnpm test" failed with exit code 1',
  retryable: true,
};

function step(patch: Partial<WorkflowStepState>): WorkflowStepState {
  return {
    stepId: "tests",
    status: "completed",
    attempts: 1,
    threadId: null,
    questionId: null,
    output: null,
    nextRetryAt: null,
    failure: null,
    startedAt: AT,
    endedAt: AT,
    ...patch,
  };
}

function showRun(status: WorkflowRun["status"], stepStates: WorkflowStepState[]) {
  const run: WorkflowRun = {
    id: "run-1",
    workflowId: "wf-1",
    workflowName: "Nightly tests",
    projectId: "chorus",
    status,
    triggerKind: "daily",
    stepIndex: stepStates.length - 1,
    stepStates,
    input: "",
    subject: "",
    headers: {},
    tags: [],
    failure: status === "failed" ? FAILURE : null,
    createdAt: AT,
    updatedAt: AT,
  };
  const { client } = rpcFixture();
  render(
    <WorkflowsTab
      workflows={[]}
      runs={[run]}
      projects={[]}
      providers={[]}
      client={client}
      toast={vi.fn()}
    />,
  );
  client.close();
}

afterEach(cleanup);

describe("a workflow run on the Runs list", () => {
  it("shows what a failed command printed, under the failure", () => {
    showRun("failed", [
      step({
        status: "failed",
        failure: FAILURE,
        output: "FAIL src/login.test.ts: expected 200, got 500\n",
      }),
    ]);
    const output = within(screen.getByRole("group", { name: "Output of tests" })).getByText(
      /expected 200, got 500/,
    );
    const failure = screen.getByText(FAILURE.message);
    expect(failure.compareDocumentPosition(output) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the output while the command waits for its next try", () => {
    showRun("running", [
      step({ status: "retrying", nextRetryAt: AT, failure: FAILURE, output: "ECONNREFUSED" }),
    ]);
    expect(screen.getByText("ECONNREFUSED")).toBeTruthy();
  });

  it("shows the last lines of a long output, and all of it on request", async () => {
    const output = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    showRun("failed", [step({ status: "failed", failure: FAILURE, output })]);
    const block = screen.getByRole("group", { name: "Output of tests" });
    expect(block.textContent).toContain("line 40");
    expect(block.textContent).not.toContain("line 28\n");

    await userEvent.setup().click(screen.getByRole("button", { name: "Show all 40 lines" }));
    expect(block.textContent).toContain("line 1\n");
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("shows no output block for a step that passed or printed nothing", () => {
    showRun("failed", [
      step({ stepId: "build", output: "built in 3 s" }),
      step({ status: "failed", failure: FAILURE, output: " \n" }),
    ]);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByText("built in 3 s")).toBeNull();
  });
});
