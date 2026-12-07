import type { WorkflowStep } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aWorkflow, aWorkflowRun } from "@tests/support/entities.js";

import { executeStep, type StepInput } from "./workflowSteps.js";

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
});
