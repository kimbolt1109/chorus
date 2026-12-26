import type { ScheduleDelivery, ScheduledTask } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAutomationRig,
  type AutomationRig,
  type AutomationRigOptions,
} from "@tests/support/automation.js";
import { aRun, aScheduleDelivery, aScheduledTask, aThread } from "@tests/support/entities.js";

import { startAutomationHarness } from "./automationHarness.js";

const START = new Date("2026-12-04T18:00:00.000Z");
const QUARTERLY: Partial<ScheduledTask> = {
  schedule: { kind: "interval", everyMinutes: 15 },
  nextRunAt: START.toISOString(),
};
const PREVIOUS_OPEN = "The previous run has not finished";
const PROFILE_FULL = "This account already has 2 scheduled sessions open";

let rig: AutomationRig;

function open(options: AutomationRigOptions, ...tasks: ScheduledTask[]): void {
  rig = createAutomationRig(options);
  rig.streams.store.transaction((tx) => {
    for (const task of tasks) tx.putScheduledTask(task);
  });
}

function log(taskId = "task-1"): Pick<ScheduleDelivery, "status" | "note" | "triggerKind">[] {
  return rig.streams.store
    .listScheduleDeliveries({ taskId, limit: 200 })
    .map(({ status, note, triggerKind }) => ({ status, note, triggerKind }))
    .reverse();
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});

afterEach(async () => {
  await rig.schedules.shutdown();
  rig.streams.store.close();
  vi.useRealTimers();
});

describe("a schedule whose previous run is still open", () => {
  it("opens one session in a night, not one per slot", async () => {
    open({ sentRunStatus: "waiting" }, aScheduledTask(QUARTERLY));
    rig.schedules.startTimers();

    await rig.pass(8 * 60 - 1);

    expect(rig.sent).toHaveLength(1);
    const [first, ...later] = log();
    expect(first?.status).toBe("started");
    expect(later).toHaveLength(31);
    expect(new Set(later.map((entry) => `${entry.status}: ${entry.note}`))).toEqual(
      new Set([`skipped: ${PREVIOUS_OPEN}`]),
    );
  });

  it.each(["queued", "running", "waiting"] as const)(
    "skips a slot while that run is %s and runs again when it ended",
    async (status) => {
      open(
        { sentRunStatus: status },
        aScheduledTask({ ...QUARTERLY, destination: "continue_thread" }),
      );
      rig.schedules.startTimers();
      await rig.pass(16);
      expect(rig.sent).toHaveLength(1);

      rig.setRun(rig.sent[0]?.runId ?? "", "failed");
      await rig.pass(15);

      expect(rig.sent).toHaveLength(2);
      expect(log().map((entry) => entry.status)).toEqual(["started", "skipped", "started"]);
    },
  );

  it("still runs when a person asks for it", async () => {
    open({ sentRunStatus: "waiting" }, aScheduledTask(QUARTERLY));
    rig.schedules.startTimers();
    await rig.pass(1);

    const delivery = await rig.schedules.runNow({ taskId: "task-1" });

    expect(delivery.status).toBe("started");
    expect(rig.sent).toHaveLength(2);
  });
});

describe("an account that already has its scheduled sessions open", () => {
  const daily = (id: string): ScheduledTask =>
    aScheduledTask({
      id,
      prompt: id,
      schedule: { kind: "daily", time: "09:00" },
      nextRunAt: START.toISOString(),
    });

  it("holds a due schedule until one of them ends", async () => {
    open({ sentRunStatus: "running" }, daily("a"), daily("b"), daily("c"));
    rig.schedules.startTimers();
    await rig.pass(60);
    expect(rig.sent.map((entry) => entry.text)).toEqual(["a", "b"]);
    expect(log("c")).toEqual([]);

    rig.setRun(rig.sent[0]?.runId ?? "", "completed");
    await rig.pass(1);

    expect(rig.sent.map((entry) => entry.text)).toEqual(["a", "b", "c"]);
    expect(log("c").map((entry) => entry.status)).toEqual(["started"]);
  });

  it("skips the held slot with the reason once the next slot is due", async () => {
    open(
      { sentRunStatus: "running" },
      daily("a"),
      daily("b"),
      aScheduledTask({ ...QUARTERLY, id: "c", prompt: "c" }),
    );
    rig.schedules.startTimers();

    await rig.pass(31);

    expect(log("c")).toEqual([
      { status: "skipped", note: PROFILE_FULL, triggerKind: "timer" },
      { status: "skipped", note: PROFILE_FULL, triggerKind: "timer" },
    ]);
  });

  it("holds the catch-up runs of a restart too", async () => {
    open({ sentRunStatus: "running" }, daily("a"), daily("b"), daily("c"));

    rig.schedules.recoverOnStartup();
    rig.schedules.startTimers();
    await rig.pass(1);
    expect(rig.sent.map((entry) => entry.text)).toEqual(["a", "b"]);

    rig.setRun(rig.sent[1]?.runId ?? "", "completed");
    await rig.pass(1);

    expect(log("c")).toEqual([{ status: "started", note: null, triggerKind: "catchup" }]);
  });

  it("does not count another account's sessions", async () => {
    open(
      { sentRunStatus: "running" },
      daily("a"),
      daily("b"),
      aScheduledTask({ ...daily("c"), modelRef: { profileId: "codex", model: "gpt" } }),
    );
    rig.schedules.startTimers();

    await rig.pass(1);

    expect(rig.sent.map((entry) => entry.text)).toEqual(["a", "b", "c"]);
  });
});

describe("a prompt that never ran because the server restarted", () => {
  const RESTARTED = {
    class: "transport_error",
    message: "Interrupted because the server restarted before the turn finished",
    code: "server_restarted",
    retryable: true,
  } as const;

  it("turns its delivery into a failed one and tells connected clients", () => {
    open({}, aScheduledTask({ enabled: false }));
    const { store } = rig.streams;
    store.transaction((tx) => {
      tx.putThread(aThread());
      const runs = {
        lost: { startedAt: null, failure: RESTARTED },
        begun: { startedAt: START.toISOString(), failure: RESTARTED },
        stopped: { startedAt: null, failure: null },
      };
      for (const [index, [id, patch]] of Object.entries(runs).entries()) {
        tx.putRun(aRun({ id, ordinal: index + 1, status: "interrupted", ...patch }));
        tx.putScheduleDelivery(aScheduleDelivery({ id, runId: id, status: "started" }));
      }
    });

    rig.schedules.recoverOnStartup();
    rig.schedules.recoverOnStartup();

    const status = (id: string): string | undefined =>
      store.listScheduleDeliveries({ limit: 10 }).find((entry) => entry.id === id)?.status;
    expect(status("lost")).toBe("failed");
    expect(status("begun")).toBe("started");
    expect(status("stopped")).toBe("started");
    const { events } = store.readEvents("automation", 0, { maxEvents: 10, maxBytes: 100_000 });
    expect(events.map((entry) => entry.payload)).toEqual([
      {
        type: "delivery.added",
        delivery: expect.objectContaining({
          id: "lost",
          status: "failed",
          note: "The server restarted before this run began",
        }),
      },
    ]);
  });

  it("says so in the log of the real app", async () => {
    vi.useRealTimers();
    open({});
    const harness = await startAutomationHarness();
    try {
      const task = await harness.call("schedules.save", {
        task: {
          name: "Ask",
          projectId: harness.projectId,
          prompt: "show me everything",
          modelRef: { profileId: "claude", model: "replay-fast" },
          mode: "ask",
          schedule: { kind: "interval", everyMinutes: 60 },
          destination: "continue_thread",
          enabled: true,
        },
      });
      for (let index = 0; index < 3; index += 1) {
        await harness.call("schedules.runNow", { taskId: task.id });
      }

      await harness.restart();

      const statuses = (await harness.deliveries(task.id)).map((entry) => entry.status);
      expect(statuses).toEqual(["failed", "failed", "started"]);
    } finally {
      await harness.close();
    }
  }, 60_000);
});
