import type { WorkflowDefinition, WorkflowRun } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAutomationRig, type AutomationRig } from "@tests/support/automation.js";
import { aWorkflow, aWorkflowRun } from "@tests/support/entities.js";

const START = new Date("2026-12-04T18:00:00.000Z");
const AGENT: WorkflowDefinition["steps"] = [
  {
    id: "work",
    title: "Work",
    kind: "agent",
    prompt: "Look for problems",
    modelRef: { profileId: "claude-main", model: "opus" },
    mode: "ask",
    useWorktree: false,
  },
];
const HOURLY: Partial<WorkflowDefinition> = {
  steps: AGENT,
  triggers: [
    { kind: "interval", everyMinutes: 60 },
    { kind: "webhook", token: "a".repeat(48), hmacSecret: null, coalesceSeconds: 0 },
  ],
  nextRunAt: START.toISOString(),
};
const APPROVAL: WorkflowDefinition["steps"] = [
  {
    id: "approve",
    title: "Approve",
    kind: "approval",
    prompt: "Ship it?",
    questionKind: "approval",
    choices: ["Approve", "Reject"],
    requireReason: false,
  },
];

let rig: AutomationRig;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  rig = createAutomationRig();
});

afterEach(async () => {
  await rig.workflows.shutdown();
  rig.streams.store.close();
  vi.useRealTimers();
});

function seed(...workflows: WorkflowDefinition[]): void {
  rig.streams.store.transaction((tx) => {
    for (const workflow of workflows) tx.putWorkflow(workflow);
  });
}

function runs(status: WorkflowRun["status"], workflowId = "workflow-1"): WorkflowRun[] {
  return rig.streams.store.listWorkflowRuns({ workflowId }).filter((run) => run.status === status);
}

function skipNotes(): unknown[] {
  return rig.logged.filter((line) => line.message.includes("skipped")).map((line) => line.fields);
}

describe("a timed workflow that cannot start yet", () => {
  it("keeps one run waiting behind a paused run, however many slots pass", async () => {
    seed(aWorkflow(HOURLY));
    rig.turnOutcome = { status: "failed", failure: null };
    rig.workflows.startTimers();

    await rig.pass(23.5 * 60);

    expect(runs("paused")).toHaveLength(1);
    expect(runs("queued")).toHaveLength(1);
    expect(skipNotes()).toEqual([expect.objectContaining({ workflowId: "workflow-1" })]);
    const next = rig.streams.store.getWorkflow("workflow-1")?.nextRunAt ?? "";
    expect(Date.parse(next)).toBeGreaterThan(Date.now());

    rig.turnOutcome = { status: "completed", failure: null };
    await rig.workflows.cancel({ runId: runs("paused")[0]?.id ?? "" });
    await rig.pass(1);

    expect(runs("completed")).toHaveLength(1);
    expect(runs("queued")).toHaveLength(0);
  });

  it("keeps one run waiting behind an approval nobody answers", async () => {
    seed(aWorkflow({ ...HOURLY, steps: APPROVAL }));
    rig.workflows.startTimers();

    await rig.pass(8 * 60);

    expect(runs("awaiting_human")).toHaveLength(1);
    expect(runs("queued")).toHaveLength(1);
  });

  it("keeps one run waiting after a restart paused the running one", async () => {
    seed(aWorkflow(HOURLY));
    rig.turnOutcome = null;
    rig.workflows.startTimers();
    await rig.pass(1);
    expect(runs("running")).toHaveLength(1);

    await rig.restart();
    rig.workflows.recoverOnStartup();
    rig.workflows.startTimers();
    await rig.pass(8 * 60);

    expect(runs("paused")).toHaveLength(1);
    expect(runs("queued")).toHaveLength(1);
    expect(rig.turns).toHaveLength(1);
  });

  it("still queues every run a person or a webhook asked for", async () => {
    seed(aWorkflow({ ...HOURLY, steps: APPROVAL }));
    rig.workflows.startTimers();
    await rig.pass(2 * 60);

    await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.workflows.start({ workflowId: "workflow-1" });
    const target = rig.workflows.findWebhookTarget("a".repeat(48));
    if (target === null) throw new Error("no webhook");
    await rig.workflows.triggerByWebhook(target, { body: "one", headers: {} });

    expect(runs("queued").map((run) => run.triggerKind)).toEqual(
      expect.arrayContaining(["interval", "manual", "manual", "webhook"]),
    );
  });
});

describe("turning a workflow off", () => {
  it("cancels the timed run that waits and keeps the one a person started", async () => {
    seed(aWorkflow({ ...HOURLY, steps: APPROVAL }));
    rig.workflows.startTimers();
    await rig.pass(2 * 60);
    await rig.workflows.start({ workflowId: "workflow-1" });

    const stored = rig.streams.store.getWorkflow("workflow-1");
    if (stored === null) throw new Error("no workflow");
    await rig.workflows.save({ workflow: { ...stored, enabled: false } });

    expect(runs("cancelled").map((run) => run.triggerKind)).toEqual(["interval"]);
    expect(runs("queued").map((run) => run.triggerKind)).toEqual(["manual"]);
    expect(runs("awaiting_human")).toHaveLength(1);
  });
});

describe("starting with a pile of timed runs from an earlier version", () => {
  it("keeps the oldest of a workflow that is on and none of one that is off", async () => {
    seed(aWorkflow({ ...HOURLY, nextRunAt: null }), aWorkflow({ id: "off", enabled: false }));
    const waiting = (id: string, workflowId: string, hour: number): WorkflowRun =>
      aWorkflowRun({
        id,
        workflowId,
        status: "queued",
        triggerKind: "interval",
        createdAt: `2026-12-04T0${hour}:00:00.000Z`,
      });
    rig.streams.store.transaction((tx) => {
      tx.putWorkflowRun(aWorkflowRun({ id: "held", status: "paused" }));
      tx.putWorkflowRun(waiting("second", "workflow-1", 2));
      tx.putWorkflowRun(waiting("first", "workflow-1", 1));
      tx.putWorkflowRun(waiting("third", "workflow-1", 3));
      tx.putWorkflowRun(waiting("lost", "off", 1));
    });

    rig.workflows.recoverOnStartup();
    await rig.pass(1);

    expect(runs("queued").map((run) => run.id)).toEqual(["first"]);
    expect(runs("cancelled").map((run) => run.id)).toEqual(
      expect.arrayContaining(["second", "third"]),
    );
    expect(runs("cancelled", "off").map((run) => run.id)).toEqual(["lost"]);
    expect(rig.turns).toEqual([]);
  });
});
