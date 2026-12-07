import type { CheckRunResult } from "@/domain/teams/teamPorts.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { WorkflowRunner } from "@/domain/automation/workflowRunner.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject, aWorkflow, aWorkflowRun } from "@tests/support/entities.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";
import { afterEach, describe, expect, it } from "vitest";

const RUN_ID = "workflow-run-1";
const NOW = "2026-12-08T12:00:00.000Z";

const rigs: StreamRig[] = [];

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.store.close();
});

function pendingState(stepId: string) {
  return {
    stepId,
    status: "pending" as const,
    attempts: 0,
    threadId: null,
    questionId: null,
    output: null,
    nextRetryAt: null,
    failure: null,
    startedAt: null,
    endedAt: null,
  };
}

/**
 * A runner over a real store whose command runner starts shutting the runner down while the first
 * command is finishing, the way SIGINT can arrive just as a process exits.
 */
function setup(stepIds: string[], outcome: (command: string) => Partial<CheckRunResult>) {
  const rig = createStreamRig();
  rigs.push(rig);
  const workflow = aWorkflow({
    steps: stepIds.map((id) => ({
      id,
      title: id,
      kind: "command" as const,
      command: `run-${id}`,
      timeoutMs: 5_000,
      retryDelaysMinutes: [],
    })),
  });
  rig.store.transaction((tx) => {
    tx.putProject(aProject({ id: "project-1" }));
    tx.putWorkflow(workflow);
    tx.putWorkflowRun(aWorkflowRun({ stepStates: stepIds.map(pendingState) }));
  });

  const commands: string[] = [];
  let shutdown: Promise<void> | null = null;
  // eslint-disable-next-line prefer-const -- assigned after the checkRunner closure captures it
  let runner: WorkflowRunner;
  const checkRunner: CheckCommandRunner = {
    run: (_cwd, command) => {
      commands.push(command);
      if (commands.length === 1) shutdown = runner.shutdown();
      return Promise.resolve({
        command,
        passed: true,
        exitCode: 0,
        tail: "done",
        ...outcome(command),
      });
    },
  };
  runner = new WorkflowRunner({
    store: rig.store,
    unitOfWork: rig.unitOfWork,
    threads: {} as ThreadServicePort,
    checkRunner,
    platform: "linux",
    clock: () => NOW,
    newId: () => "id",
  });

  return {
    rig,
    commands,
    async run() {
      runner.start(RUN_ID);
      await expect.poll(() => shutdown).not.toBeNull();
      await shutdown;
    },
    current: () => rig.store.getWorkflowRun(RUN_ID),
  };
}

describe("workflow shutdown while a command step finishes", () => {
  it("records the finished step and does not start the next one", async () => {
    const harness = setup(["first", "second"], () => ({}));

    await harness.run();

    const run = harness.current();
    expect(harness.commands).toEqual(["run-first"]);
    expect(run?.stepIndex).toBe(1);
    expect(run?.status).toBe("running");
    expect(run?.stepStates.map((state) => state.status)).toEqual(["completed", "pending"]);
    expect(run?.stepStates[0]?.output).toBe("done");
  });

  it("completes the run when the step that finished was the last one", async () => {
    const harness = setup(["only"], () => ({}));

    await harness.run();

    const run = harness.current();
    expect(run?.status).toBe("completed");
    expect(run?.stepStates[0]?.status).toBe("completed");
  });

  it("leaves a step that did not pass as running so a restart runs it again", async () => {
    const harness = setup(["first", "second"], () => ({ passed: false, exitCode: 1 }));

    await harness.run();

    const run = harness.current();
    expect(run?.stepIndex).toBe(0);
    expect(run?.stepStates[0]?.status).toBe("running");
    expect(run?.status).toBe("running");
  });
});
