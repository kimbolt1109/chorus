import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { WorkflowDefinition } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

import { createAutomationRig, type AutomationRig } from "@tests/support/automation.js";
import { aProject, aScheduledTask, aWorkflow, aWorkflowRun } from "@tests/support/entities.js";
import { createRepo, createTempDir } from "@tests/support/gitRepo.js";

import { startAutomationHarness } from "./automationHarness.js";

const START = new Date("2026-12-04T18:00:00.000Z");
const DUE = START.toISOString();

let rig: AutomationRig;
let unhandled: unknown[];
const noteUnhandled = (error: unknown): void => {
  unhandled.push(error);
};

beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", noteUnhandled);
  vi.useFakeTimers({ now: START });
  rig = createAutomationRig();
});

afterEach(async () => {
  await rig.schedules.shutdown();
  await rig.workflows.shutdown();
  rig.streams.store.close();
  vi.useRealTimers();
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", noteUnhandled);
  expect(unhandled).toEqual([]);
});

function errors(): unknown[] {
  return rig.logged.filter((line) => line.level === "error").map((line) => line.fields);
}

/** Refuses the given call of a store method, counted from 1, and no other. */
function failOnce(method: string, call: number): void {
  let calls = 0;
  rig.failWrite = (called) => called === method && (calls += 1) === call;
}

/** Refuses a store method from the given call on. */
function failFrom(method: string, call: number): void {
  let calls = 0;
  rig.failWrite = (called) => called === method && (calls += 1) >= call;
}

function hourly(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  const triggers: WorkflowDefinition["triggers"] = [{ kind: "interval", everyMinutes: 60 }];
  return aWorkflow({ triggers, nextRunAt: DUE, ...overrides });
}

function statuses(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const run of rig.streams.store.listWorkflowRuns({ workflowId: "workflow-1" })) {
    counts[run.status] = (counts[run.status] ?? 0) + 1;
  }
  return counts;
}

describe("a database error while a timer fires", () => {
  it("keeps the other schedules running and delivers the failed one on the next tick", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putScheduledTask(aScheduledTask({ id: "a", prompt: "first", nextRunAt: DUE }));
      tx.putScheduledTask(aScheduledTask({ id: "b", prompt: "second", nextRunAt: DUE }));
    });
    rig.failWrite = (method, { id }) => method === "putScheduledTask" && id === "a";
    rig.schedules.startTimers();

    await rig.pass(0.25);

    expect(rig.sent.map((entry) => entry.text)).toEqual(["second"]);
    expect(errors()).toEqual([expect.objectContaining({ taskId: "a" })]);

    rig.failWrite = () => false;
    await rig.pass(0.25);

    expect(rig.sent.map((entry) => entry.text)).toEqual(["second", "first"]);
  });

  it("does not lose a workflow's slot when its run cannot be stored", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putWorkflow(
        aWorkflow({ triggers: [{ kind: "interval", everyMinutes: 60 }], nextRunAt: DUE }),
      );
      tx.putWorkflow(
        aWorkflow({
          id: "workflow-2",
          triggers: [{ kind: "interval", everyMinutes: 60 }],
          nextRunAt: DUE,
        }),
      );
    });
    let failures = 0;
    rig.failWrite = (method) => method === "putWorkflowRun" && (failures += 1) === 1;
    rig.workflows.startTimers();

    await rig.pass(0.25);

    expect(rig.streams.store.getWorkflow("workflow-1")?.nextRunAt).toBe(DUE);
    expect(rig.streams.store.listWorkflowRuns({ workflowId: "workflow-2" })).toHaveLength(1);
    expect(errors()).toEqual([expect.objectContaining({ workflowId: "workflow-1" })]);

    await rig.pass(0.25);

    expect(rig.streams.store.listWorkflowRuns({ workflowId: "workflow-1" })).toHaveLength(1);
  });

  it("tries a command step's retry again when the retry could not be stored", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putWorkflow(
        aWorkflow({
          steps: [
            {
              id: "check",
              title: "Run the checks",
              kind: "command",
              command: "exit 0",
              timeoutMs: 5_000,
              retryDelaysMinutes: [5],
            },
          ],
        }),
      );
    });
    rig.commandResult = { passed: false, exitCode: 1 };
    const run = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(1);
    expect(rig.streams.store.getWorkflowRun(run.id)?.stepStates[0]?.status).toBe("retrying");

    rig.commandResult = {};
    rig.failWrite = (method) => method === "putWorkflowRun";
    await rig.pass(4);
    expect(errors()).toEqual([expect.objectContaining({ runId: run.id })]);

    rig.failWrite = () => false;
    await rig.pass(1);

    expect(rig.streams.store.getWorkflowRun(run.id)?.status).toBe("completed");
  });

  it("tells the caller of runNow and nobody else when the delivery cannot be recorded", async () => {
    rig.streams.store.transaction((tx) => tx.putScheduledTask(aScheduledTask()));
    rig.failWrite = (method) => method === "putScheduleDelivery";

    await expect(rig.schedules.runNow({ taskId: "task-1" })).rejects.toThrow("database is locked");
  });
});

describe("a database error while a workflow run moves on", () => {
  const checkSteps = (retryDelaysMinutes: number[] = []): WorkflowDefinition["steps"] => [
    {
      id: "check",
      title: "Run the checks",
      kind: "command",
      command: "npm test",
      timeoutMs: 5_000,
      retryDelaysMinutes,
    },
  ];
  const agentSteps: WorkflowDefinition["steps"] = [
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

  // A run is written when it is created, when its step starts and when the step has a result.
  it.each([
    ["the start of a step", 2],
    ["the result of a step", 3],
  ])("goes on with later slots when %s could not be stored", async (_what, write) => {
    rig.streams.store.transaction((tx) => tx.putWorkflow(hourly({ steps: checkSteps() })));
    failOnce("putWorkflowRun", write);
    rig.workflows.startTimers();

    await rig.pass(24 * 60 - 1);

    expect(statuses()).toEqual({ completed: 24 });
    expect(rig.commands).toHaveLength(24);
    expect(errors()).toHaveLength(1);
  });

  it.each([
    ["passed", {}, [], "completed"],
    ["failed", { passed: false, exitCode: 1 }, [], "failed"],
    ["waits for a retry", { passed: false, exitCode: 1 }, [60], "running"],
  ])(
    "stores the result of a command that %s without running it again",
    async (_what, result, retryDelaysMinutes, status) => {
      rig.streams.store.transaction((tx) =>
        tx.putWorkflow(aWorkflow({ steps: checkSteps(retryDelaysMinutes) })),
      );
      rig.commandResult = { tail: "3 tests", ...result };
      failFrom("putWorkflowRun", 3);
      rig.workflows.startTimers();
      const { id } = await rig.workflows.start({ workflowId: "workflow-1" });
      await rig.pass(5);
      expect(rig.streams.store.getWorkflowRun(id)?.stepStates[0]?.status).toBe("running");

      rig.failWrite = () => false;
      await rig.pass(1);

      expect(rig.streams.store.getWorkflowRun(id)).toMatchObject({
        status,
        stepStates: [{ output: "3 tests" }],
      });
      expect(rig.commands).toEqual(["npm test"]);
    },
  );

  it("does not ask an agent twice because its answer could not be stored", async () => {
    rig.streams.store.transaction((tx) => tx.putWorkflow(aWorkflow({ steps: agentSteps })));
    failFrom("putWorkflowRun", 4);
    rig.workflows.startTimers();
    const { id } = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(5);

    rig.failWrite = () => false;
    await rig.pass(1);

    expect(rig.streams.store.getWorkflowRun(id)?.status).toBe("completed");
    expect(rig.turns).toHaveLength(1);
  });

  it("starts a queued run that could not be started when the one before it ended", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putWorkflow(aWorkflow({ steps: checkSteps() }));
      tx.putWorkflowRun(aWorkflowRun({ id: "first" }));
      tx.putWorkflowRun(aWorkflowRun({ id: "second", status: "queued" }));
    });
    rig.failWrite = (_method, { id }) => id === "second";
    rig.workflows.recoverOnStartup();
    rig.workflows.startTimers();
    await rig.pass(1);
    expect(statuses()).toEqual({ completed: 1, queued: 1 });

    rig.failWrite = () => false;
    await rig.pass(1);

    expect(statuses()).toEqual({ completed: 2 });
    expect(rig.commands).toHaveLength(2);
  });

  it("ends a run whose step throws, and does not try it on every tick", async () => {
    rig.streams.store.transaction((tx) => tx.putWorkflow(aWorkflow({ steps: checkSteps() })));
    rig.commandResult = new Error("no shell");
    rig.workflows.startTimers();

    const { id } = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(5);

    expect(rig.streams.store.getWorkflowRun(id)).toMatchObject({
      status: "failed",
      failure: { message: "no shell" },
    });
    expect(rig.commands).toHaveLength(1);
  });

  it("keeps a run going when it could not be cancelled, and cancels it the next time", async () => {
    rig.streams.store.transaction((tx) => tx.putWorkflow(aWorkflow({ steps: agentSteps })));
    rig.turnOutcome = null;
    rig.workflows.startTimers();
    const { id } = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(1);

    rig.failWrite = (method) => method === "putWorkflowRun";
    await expect(rig.workflows.cancel({ runId: id })).rejects.toThrow("database is locked");
    rig.failWrite = () => false;
    await rig.pass(1);
    expect(rig.streams.store.getWorkflowRun(id)?.status).toBe("running");
    expect(rig.interrupted).toEqual([]);

    await rig.workflows.cancel({ runId: id });
    await rig.pass(1);

    expect(rig.interrupted).toEqual(rig.turns);

    expect(rig.streams.store.getWorkflowRun(id)?.status).toBe("cancelled");
    expect(rig.turns).toHaveLength(1);
  });

  it("does not hold up a shutdown while a result waits to be stored", async () => {
    rig.streams.store.transaction((tx) => tx.putWorkflow(aWorkflow({ steps: checkSteps() })));
    failFrom("putWorkflowRun", 3);
    const { id } = await rig.workflows.start({ workflowId: "workflow-1" });
    await rig.pass(0.1);

    rig.failWrite = () => false;
    await rig.workflows.shutdown();

    expect(rig.streams.store.getWorkflowRun(id)?.status).toBe("completed");
  });
});

describe("a database error while the server starts", () => {
  it("recovers the other runs and schedules", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putWorkflow(aWorkflow());
      tx.putWorkflowRun(aWorkflowRun({ id: "broken" }));
      tx.putWorkflowRun(aWorkflowRun({ id: "sound" }));
      tx.putScheduledTask(aScheduledTask({ id: "a", prompt: "first", nextRunAt: DUE }));
      tx.putScheduledTask(aScheduledTask({ id: "b", prompt: "second", nextRunAt: DUE }));
    });
    rig.failWrite = (_method, { id }) => id === "broken" || id === "a";

    rig.workflows.recoverOnStartup();
    rig.schedules.recoverOnStartup();
    await rig.pass(0.1);

    expect(rig.streams.store.getWorkflowRun("sound")?.status).toBe("completed");
    expect(rig.sent.map((entry) => entry.text)).toEqual(["second"]);
    expect(errors()).toEqual([
      expect.objectContaining({ runId: "broken" }),
      expect.objectContaining({ taskId: "a" }),
    ]);

    rig.failWrite = () => false;
    rig.workflows.startTimers();
    await rig.pass(0.25);

    expect(rig.streams.store.getWorkflowRun("broken")?.status).toBe("completed");
  });

  it("does not stop an hourly workflow for good", async () => {
    rig.streams.store.transaction((tx) => {
      tx.putWorkflow(hourly());
      tx.putWorkflowRun(aWorkflowRun({ id: "interrupted" }));
    });
    failOnce("putWorkflowRun", 1);

    rig.workflows.recoverOnStartup();
    rig.workflows.startTimers();
    await rig.pass(24 * 60 - 1);

    expect(statuses()).toEqual({ completed: 25 });
  });

  it("boots and fires what is due when one stored run cannot be read", async () => {
    vi.useRealTimers();
    const repo = createRepo();
    const dataDir = createTempDir("chorus automation bad row ");
    const path = join(dataDir, "chorus.sqlite");
    const store = openSqliteStore({ path, clock: () => DUE });
    store.transaction((tx) => {
      tx.putProject(aProject({ path: repo.dir }));
      tx.putWorkflow(aWorkflow());
      tx.putWorkflowRun(aWorkflowRun());
      tx.putScheduledTask(
        aScheduledTask({
          modelRef: { profileId: "replay", model: "replay-fast" },
          nextRunAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      );
    });
    store.close();
    const database = new DatabaseSync(path);
    database.exec(`UPDATE workflow_runs SET payload_json = '{"from":"a newer version"}'`);
    database.close();

    const harness = await startAutomationHarness({ repo, dataDir, projectId: "project-1" });
    try {
      await harness.waitFor(async () => {
        const deliveries = await harness.deliveries("task-1");
        return deliveries.length === 1 ? deliveries : null;
      }, "the catch-up delivery");
    } finally {
      await harness.close();
    }
  }, 60_000);
});
