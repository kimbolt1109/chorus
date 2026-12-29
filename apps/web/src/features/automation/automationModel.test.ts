import type { PermissionMode, ProviderEntry, ScheduleDelivery, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { agentOn, lastRunFailure, modeChoices, startingAgent } from "./automationModel";

const { shell } = createDemoData();

/** A demo tool, installed or not, that runs in these modes. */
function tool(id: string, modes: PermissionMode[], isInstalled = true): ProviderEntry {
  const entry = shell.providers.find(({ profile }) => profile.id === id);
  if (entry === undefined || entry.status === null) throw new Error(`No demo tool ${id}`);
  return {
    ...entry,
    capabilities: { ...entry.capabilities, permissionModes: modes },
    status: isInstalled ? entry.status : { ...entry.status, installed: false, models: [] },
  };
}

const CLAUDE = tool("claude", ["full", "ask", "plan"]);

describe("what a new agent starts with", () => {
  it("is a tool that is installed, not the first in the list", () => {
    const missing = tool("agy", ["ask", "full"], false);
    expect(startingAgent([missing, CLAUDE])).toEqual({
      modelRef: { profileId: "claude", model: CLAUDE.status?.models[0]?.id },
      mode: "plan",
    });
  });

  it("is a mode the tool has: the strictest when it has no Plan mode", () => {
    expect(startingAgent([tool("agy", ["full", "edits", "ask"])]).mode).toBe("ask");
  });

  it("is the first tool that is on while none is known to be ready", () => {
    const missing = tool("agy", ["ask"], false);
    expect(startingAgent([missing])).toEqual({
      modelRef: { profileId: "agy", model: "default" },
      mode: "ask",
    });
    expect(startingAgent([])).toEqual({
      modelRef: { profileId: "", model: "default" },
      mode: "plan",
    });
  });

  it("takes the model and, where it has to, the mode of the tool it is moved to", () => {
    const agy = tool("agy", ["ask", "full"]);
    expect(agentOn("agy", "plan", [CLAUDE, agy])).toEqual({
      modelRef: { profileId: "agy", model: agy.status?.models[0]?.id },
      mode: "ask",
    });
    expect(agentOn("agy", "full", [CLAUDE, agy]).mode).toBe("full");
  });
});

describe("the modes on offer", () => {
  it("are the tool's, strictest first, with the saved one so that it can be seen", () => {
    expect(modeChoices("claude", "ask", [CLAUDE])).toEqual(["plan", "ask", "full"]);
    expect(modeChoices("claude", "auto", [CLAUDE])).toEqual(["plan", "ask", "auto", "full"]);
  });

  it("are all of them for a tool that is not known", () => {
    expect(modeChoices("gone", "ask", [])).toHaveLength(5);
  });
});

describe("the failure of a task's last run", () => {
  const [first] = shell.threads;
  if (first === undefined) throw new Error("The demo has no thread");
  const failure = { class: "unknown" as const, message: "No such mode", retryable: false };
  const failed: Thread = { ...first, id: "t1", lastRunId: "r2", lastError: failure };
  const delivery = (patch: Partial<ScheduleDelivery>): ScheduleDelivery => ({
    id: "d1",
    taskId: "task-1",
    triggerKind: "timer",
    status: "started",
    threadId: "t1",
    runId: "r2",
    note: null,
    at: "2026-12-26T02:00:00.000Z",
    ...patch,
  });

  it("is what its thread failed with", () => {
    expect(lastRunFailure("task-1", [delivery({})], [failed])).toEqual({
      message: "No such mode",
      threadId: "t1",
    });
  });

  it("is why it could not start, when it did not", () => {
    const refused = delivery({ status: "failed", threadId: null, runId: null, note: "No project" });
    expect(lastRunFailure("task-1", [refused], [])).toEqual({
      message: "No project",
      threadId: null,
    });
  });

  it("is nothing for a run that worked, an older run, another task or a thread that went on", () => {
    const fine: Thread = { ...failed, id: "t2", lastRunId: "r3", lastError: null };
    const newer = delivery({
      id: "d2",
      threadId: "t2",
      runId: "r3",
      at: "2026-12-27T02:00:00.000Z",
    });
    const skipped = delivery({ id: "d3", status: "skipped", at: "2026-12-28T02:00:00.000Z" });
    expect(lastRunFailure("task-1", [newer, delivery({}), skipped], [failed, fine])).toBeNull();
    expect(lastRunFailure("task-2", [delivery({})], [failed])).toBeNull();
    expect(lastRunFailure("task-1", [delivery({ runId: "r1" })], [failed])).toBeNull();
    expect(lastRunFailure("task-1", [delivery({})], [])).toBeNull();
  });
});
