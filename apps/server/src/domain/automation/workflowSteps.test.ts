import type { WorkflowStep } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aWorkflow, aWorkflowRun } from "@tests/support/entities.js";

import { pendingStepState } from "./workflowRuns.js";
import { commandEnv, executeStep, templateContext, type StepInput } from "./workflowSteps.js";

function commandStep(command: string): Extract<WorkflowStep, { kind: "command" }> {
  return {
    id: "step",
    title: "Command",
    kind: "command",
    command,
    timeoutMs: 5_000,
    retryDelaysMinutes: [],
  };
}

function stepInput(command: string, platform: NodeJS.Platform) {
  const run = vi.fn<CheckCommandRunner["run"]>(() =>
    Promise.resolve({ command, passed: true, exitCode: 0, tail: "ok" }),
  );
  const input: StepInput = {
    workflow: aWorkflow(),
    run: aWorkflowRun({ input: "x & calc" }),
    step: commandStep(command),
    attempts: 1,
    cwd: "/repo",
    signal: new AbortController().signal,
    platform,
    threads: {} as ThreadServicePort,
    checkRunner: { run },
    newId: () => "id",
    now: () => "2026-12-08T12:00:00.000Z",
    onThread: () => undefined,
  };
  return { input, run };
}

describe("executeStep command steps", () => {
  it("fails a Windows command that expands %CHORUS_INPUT% without ever starting a shell", async () => {
    const { input, run } = stepInput("echo %CHORUS_INPUT%", "win32");

    const result = await executeStep(input, 0);

    expect(result.kind).toBe("failed");
    if (result.kind === "failed") {
      expect(result.failure.message).toContain("cmd.exe expands %VAR% before it parses");
      expect(result.failure.message).toContain("$env:CHORUS_INPUT");
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the same command on Linux, where the shell does not expand %VAR%", async () => {
    const { input, run } = stepInput("echo %CHORUS_INPUT%", "linux");

    const result = await executeStep(input, 0);

    expect(result).toMatchObject({ kind: "completed", output: "ok" });
    expect(run).toHaveBeenCalledOnce();
  });

  it("runs a Windows command that reads the variable inside the program", async () => {
    const { input, run } = stepInput(
      `node -e "process.stdout.write(process.env.CHORUS_INPUT)"`,
      "win32",
    );

    const result = await executeStep(input, 0);

    expect(result.kind).toBe("completed");
    expect(run.mock.calls[0]?.[2]).toMatchObject({
      env: expect.objectContaining({ CHORUS_INPUT: "x & calc" }),
    });
  });

  it("explains {{...}} placeholders with the quoting advice of the platform", async () => {
    const posix = await executeStep(stepInput("echo {{input}}", "linux").input, 0);
    const windows = await executeStep(stepInput("echo {{input}}", "win32").input, 0);

    expect(posix).toMatchObject({ kind: "failed" });
    expect(windows).toMatchObject({ kind: "failed" });
    if (posix.kind === "failed" && windows.kind === "failed") {
      expect(posix.failure.message).toContain('"$CHORUS_INPUT"');
      expect(windows.failure.message).toContain("read it inside the program");
    }
  });

  it("says why a command could not be run instead of naming a missing exit code", async () => {
    const { input, run } = stepInput("check", "linux");
    run.mockResolvedValue({
      command: "check",
      passed: false,
      exitCode: null,
      tail: "[check command error: could not start /bin/sh: ENOENT]",
      error: "could not start /bin/sh: ENOENT",
    });

    const result = await executeStep(input, 0);

    expect(result).toMatchObject({
      kind: "failed",
      failure: { message: 'Command "check" failed: could not start /bin/sh: ENOENT' },
    });
  });

  it("says that a command took too long", async () => {
    const { input, run } = stepInput("check", "linux");
    run.mockResolvedValue({
      command: "check",
      passed: false,
      exitCode: null,
      tail: "",
      timedOut: true,
    });

    const result = await executeStep(input, 0);

    expect(result).toMatchObject({
      failure: { message: 'Command "check" was stopped after 5 seconds' },
    });
  });
});

describe("commandEnv", () => {
  it("leaves NUL characters out, because no process starts with one in its environment", () => {
    const nul = String.fromCharCode(0);
    const run = aWorkflowRun({
      input: `a${nul}b`,
      stepIndex: 1,
      stepStates: [{ ...pendingStepState("list"), status: "completed", output: `O${nul}K${nul}` }],
    });

    expect(commandEnv(run)).toEqual({
      CHORUS_WORKFLOW_RUN_ID: run.id,
      CHORUS_INPUT: "ab",
      CHORUS_PREV_OUTPUT: "OK",
      CHORUS_STEP_LIST_OUTPUT: "OK",
    });
  });

  it("passes on only the output of steps that completed", () => {
    const run = aWorkflowRun({
      stepIndex: 1,
      stepStates: [
        { ...pendingStepState("broken"), status: "failed", output: "stack trace" },
        { ...pendingStepState("again"), status: "retrying", output: "first try" },
      ],
    });

    expect(commandEnv(run)).toEqual({ CHORUS_WORKFLOW_RUN_ID: run.id });
    expect(templateContext(run)).toMatchObject({ prevOutput: null, stepOutputs: {} });
  });
});
