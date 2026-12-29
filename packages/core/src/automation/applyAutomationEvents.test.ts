import { describe, expect, it } from "vitest";

import { AUTOMATION_DELIVERY_LIMIT, applyAutomationEvent } from "./applyAutomationEvents.js";
import {
  AutomationEventSchema,
  AutomationSnapshotSchema,
  type AutomationEvent,
  type AutomationSnapshot,
} from "./automationStreams.js";
import {
  ScheduleDeliverySchema,
  ScheduledTaskSchema,
  ScheduleSpecSchema,
} from "./scheduleModel.js";
import {
  HumanQuestionSchema,
  WorkflowDefinitionSchema,
  WorkflowRunSchema,
  WorkflowStepSchema,
  WorkflowTriggerSchema,
} from "./workflowModel.js";

const AT = "2026-12-06T00:00:00.000Z";
const MODEL = { profileId: "replay", model: "replay-fast" };

function workflow(overrides: Record<string, unknown> = {}) {
  return WorkflowDefinitionSchema.parse({
    id: "wf-1",
    name: "Nightly check",
    projectId: "project-1",
    enabled: true,
    steps: [{ id: "check", title: "Run checks", kind: "command", command: "pnpm test" }],
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  });
}

function run(id = "run-1", overrides: Record<string, unknown> = {}) {
  return WorkflowRunSchema.parse({
    id,
    workflowId: "wf-1",
    workflowName: "Nightly check",
    projectId: "project-1",
    status: "running",
    triggerKind: "manual",
    stepIndex: 0,
    stepStates: [],
    failure: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  });
}

function question(id = "q-1", overrides: Record<string, unknown> = {}) {
  return HumanQuestionSchema.parse({
    id,
    workflowRunId: "run-1",
    workflowId: "wf-1",
    workflowName: "Nightly check",
    stepId: "approve",
    title: "Approve the release",
    prompt: "Ship it?",
    kind: "approval",
    choices: ["Approve", "Reject"],
    requireReason: false,
    status: "open",
    answer: null,
    reason: null,
    createdAt: AT,
    resolvedAt: null,
    ...overrides,
  });
}

function scheduledTask(overrides: Record<string, unknown> = {}) {
  return ScheduledTaskSchema.parse({
    id: "task-1",
    name: "Morning brief",
    projectId: "project-1",
    prompt: "Summarize yesterday",
    modelRef: MODEL,
    mode: "plan",
    schedule: { kind: "interval", everyMinutes: 60 },
    destination: "new_thread",
    targetThreadId: null,
    enabled: true,
    nextRunAt: AT,
    lastRunAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  });
}

function delivery(id: string, at = AT, overrides: Record<string, unknown> = {}) {
  return ScheduleDeliverySchema.parse({
    id,
    taskId: "task-1",
    triggerKind: "timer",
    status: "started",
    threadId: null,
    runId: null,
    note: null,
    at,
    ...overrides,
  });
}

function empty(): AutomationSnapshot {
  return AutomationSnapshotSchema.parse({
    workflows: [],
    runs: [],
    questions: [],
    schedules: [],
    deliveries: [],
  });
}

describe("automation schemas", () => {
  it("fills every default on a minimal workflow definition", () => {
    const parsed = workflow();
    expect(parsed.description).toBe("");
    expect(parsed.triggers).toEqual([{ kind: "manual" }]);
    expect(parsed.concurrencyCap).toBe(1);
    expect(parsed.tags).toEqual([]);
    expect(parsed.nextRunAt).toBeNull();
    expect(parsed.lastRunAt).toBeNull();
  });

  it("defaults each workflow step kind", () => {
    const command = WorkflowStepSchema.parse({
      id: "check",
      title: "Run checks",
      kind: "command",
      command: "pnpm test",
    });
    expect(command).toMatchObject({ timeoutMs: 300_000, retryDelaysMinutes: [5, 20, 80] });

    const agent = WorkflowStepSchema.parse({
      id: "agent",
      title: "Run agent",
      kind: "agent",
      modelRef: MODEL,
      mode: "plan",
      prompt: "Inspect",
    });
    expect(agent).toMatchObject({ useWorktree: false });

    const approval = WorkflowStepSchema.parse({
      id: "approve",
      title: "Approve",
      kind: "approval",
      prompt: "Ship it?",
    });
    expect(approval).toMatchObject({
      questionKind: "approval",
      choices: ["Approve", "Reject"],
      requireReason: false,
    });
  });

  it("validates webhook triggers, schedules and their defaults", () => {
    expect(
      WorkflowTriggerSchema.parse({ kind: "webhook", token: "0123456789abcdef" }),
    ).toMatchObject({ hmacSecret: null, coalesceSeconds: 120 });
    expect(WorkflowTriggerSchema.safeParse({ kind: "webhook", token: "short" }).success).toBe(
      false,
    );
    expect(ScheduleSpecSchema.parse({ kind: "webhook", token: "0123456789abcdef" })).toMatchObject({
      duplicateKeyHeader: null,
      coalesceSeconds: 120,
    });
  });

  it("rejects a workflow without steps", () => {
    expect(
      WorkflowDefinitionSchema.safeParse({
        id: "wf",
        name: "Empty",
        projectId: "project-1",
        enabled: true,
        steps: [],
        createdAt: AT,
        updatedAt: AT,
      }).success,
    ).toBe(false);
  });
});

describe("applyAutomationEvent", () => {
  const events: AutomationEvent[] = [
    { type: "workflow.upserted", workflow: workflow() },
    { type: "workflow.removed", workflowId: "wf-1" },
    { type: "workflowRun.upserted", run: run() },
    { type: "workflowRun.removed", runId: "run-1" },
    { type: "question.upserted", question: question() },
    { type: "schedule.upserted", schedule: scheduledTask() },
    { type: "schedule.removed", taskId: "task-1" },
    { type: "delivery.added", delivery: delivery("delivery-1") },
  ];

  it("validates every event with its schema", () => {
    for (const event of events) expect(AutomationEventSchema.parse(event)).toEqual(event);
  });

  it.each(events.map((event) => [event.type, event] as const))(
    "applies %s idempotently",
    (_type, event) => {
      const once = applyAutomationEvent(empty(), event);
      const twice = applyAutomationEvent(once, event);
      expect(twice).toEqual(once);
      expect(AutomationSnapshotSchema.parse(twice)).toEqual(twice);
    },
  );

  it("replaces an entity on upsert instead of appending a duplicate", () => {
    const state = applyAutomationEvent(empty(), {
      type: "workflow.upserted",
      workflow: workflow(),
    });
    const renamed = applyAutomationEvent(state, {
      type: "workflow.upserted",
      workflow: workflow({ name: "Renamed", enabled: false }),
    });
    expect(renamed.workflows).toHaveLength(1);
    expect(renamed.workflows[0]?.name).toBe("Renamed");
  });

  it("orders workflows by case-insensitive name and runs newest first", () => {
    let state = empty();
    state = applyAutomationEvent(state, {
      type: "workflow.upserted",
      workflow: workflow({ id: "wf-b", name: "beta" }),
    });
    state = applyAutomationEvent(state, {
      type: "workflow.upserted",
      workflow: workflow({ id: "wf-a", name: "Alpha" }),
    });
    state = applyAutomationEvent(state, {
      type: "workflowRun.upserted",
      run: run("old", { createdAt: "2026-12-05T00:00:00.000Z" }),
    });
    state = applyAutomationEvent(state, {
      type: "workflowRun.upserted",
      run: run("new", { createdAt: "2026-12-07T00:00:00.000Z" }),
    });
    expect(state.workflows.map((entry) => entry.id)).toEqual(["wf-a", "wf-b"]);
    expect(state.runs.map((entry) => entry.id)).toEqual(["new", "old"]);
  });

  it("removes a workflow together with its runs and questions", () => {
    let state = empty();
    state = applyAutomationEvent(state, { type: "workflow.upserted", workflow: workflow() });
    state = applyAutomationEvent(state, { type: "workflowRun.upserted", run: run() });
    state = applyAutomationEvent(state, { type: "question.upserted", question: question() });
    state = applyAutomationEvent(state, { type: "workflow.removed", workflowId: "wf-1" });
    expect(state.workflows).toEqual([]);
    expect(state.runs).toEqual([]);
    expect(state.questions).toEqual([]);
  });

  it("keeps deliveries in order and only the newest 200", () => {
    let state = empty();
    const total = AUTOMATION_DELIVERY_LIMIT + 5;
    for (let index = 0; index < total; index += 1) {
      state = applyAutomationEvent(state, {
        type: "delivery.added",
        delivery: delivery(
          `delivery-${index.toString().padStart(3, "0")}`,
          new Date(Date.UTC(2026, 11, 6, 0, index)).toISOString(),
        ),
      });
    }
    expect(state.deliveries).toHaveLength(AUTOMATION_DELIVERY_LIMIT);
    expect(state.deliveries[0]?.id).toBe("delivery-005");
    expect(state.deliveries.at(-1)?.id).toBe(`delivery-${(total - 1).toString().padStart(3, "0")}`);
  });

  it("replaces a delivery whose result changed after it was logged", () => {
    const started = delivery("delivery-1");
    const later = delivery("delivery-2", "2026-12-06T11:00:00.000Z");
    const failed = { ...started, status: "failed" as const, note: "The server restarted" };
    const state = [started, later].reduce(
      (current, entry) =>
        applyAutomationEvent(current, { type: "delivery.added", delivery: entry }),
      empty(),
    );

    const next = applyAutomationEvent(state, { type: "delivery.added", delivery: failed });

    expect(next.deliveries).toEqual([failed, later]);
  });
});
