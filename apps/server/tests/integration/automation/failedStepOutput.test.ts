import type { WorkflowStepState } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAutomationRig, type AutomationRig } from "@tests/support/automation.js";
import { aWorkflow } from "@tests/support/entities.js";

let rig: AutomationRig;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-04T18:00:00.000Z") });
  rig = createAutomationRig();
  rig.streams.store.transaction((tx) =>
    tx.putWorkflow(
      aWorkflow({
        steps: [
          {
            id: "check",
            title: "Run the checks",
            kind: "command",
            command: "exit 1",
            timeoutMs: 5_000,
            retryDelaysMinutes: [5],
          },
        ],
      }),
    ),
  );
});

afterEach(async () => {
  await rig.workflows.shutdown();
  rig.streams.store.close();
  vi.useRealTimers();
});

function step(runId: string): WorkflowStepState | undefined {
  return rig.streams.store.getWorkflowRun(runId)?.stepStates[0];
}

describe("a command step that does not pass", () => {
  it("keeps the end of its output on every try", async () => {
    rig.commandResult = { passed: false, exitCode: 1, tail: "FAIL src/login.test.ts" };
    const run = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(1);

    expect(step(run.id)).toMatchObject({
      status: "retrying",
      output: "FAIL src/login.test.ts",
      failure: { message: 'Command "exit 1" failed with exit code 1' },
    });

    rig.commandResult = { passed: false, exitCode: 2, tail: "FAIL src/logout.test.ts" };
    await rig.pass(5);

    expect(step(run.id)).toMatchObject({ status: "failed", output: "FAIL src/logout.test.ts" });
  });
});
