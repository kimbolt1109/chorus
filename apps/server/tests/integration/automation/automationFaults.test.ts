import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
