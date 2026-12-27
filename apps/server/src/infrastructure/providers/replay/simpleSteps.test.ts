import { describe, expect, it } from "vitest";

import { makeStepRig } from "@tests/support/stepRig.js";

import type { Scheduler } from "./scheduler.js";
import { createScheduler } from "./scheduler.js";
import { reportQuota, runTodo, runToolCall, waitDelay } from "./simpleSteps.js";

describe("runToolCall", () => {
  it("shows the call running, then completed with a scripted result preview", async () => {
    const rig = makeStepRig();

    const outcome = await runToolCall(rig.ctx, {
      type: "tool_call",
      kind: "search",
      title: "Search for TODO markers",
    });

    expect(outcome).toEqual({ kind: "continue" });
    const base = {
      type: "tool_call",
      id: "item-1",
      toolName: "replay.search",
      kind: "search",
      title: "Search for TODO markers",
    };
    expect(rig.snapshots()).toEqual([
      { ...base, status: "running" },
      {
        ...base,
        status: "completed",
        resultPreview: 'Scripted search result for "Search for TODO markers".',
      },
    ]);
  });

  it("stops with the call still running when the turn is already interrupted", async () => {
    const rig = makeStepRig();
    rig.controller.abort();

    const outcome = await runToolCall(rig.ctx, {
      type: "tool_call",
      kind: "fetch",
      title: "Get it",
    });

    expect(outcome).toEqual({ kind: "stopped" });
    expect(rig.snapshots().map((item) => item.status)).toEqual(["running"]);
  });
});

describe("runTodo", () => {
  it("publishes the list once, completed, with the scripted entries", () => {
    const rig = makeStepRig();
    const items = [
      { text: "Read the brief", status: "completed" },
      { text: "Make the change", status: "in_progress" },
      { text: "Run the checks", status: "pending" },
    ] as const;

    const outcome = runTodo(rig.ctx, { type: "todo", items: [...items] });

    expect(outcome).toEqual({ kind: "continue" });
    expect(rig.snapshots()).toEqual([
      { type: "todo_list", id: "item-1", status: "completed", entries: items },
    ]);
  });
});

describe("waitDelay", () => {
  it("asks the scheduler for the scripted number of milliseconds and carries on", async () => {
    const waited: number[] = [];
    const scheduler: Scheduler = {
      tick: () => Promise.resolve(),
      delay: (ms) => {
        waited.push(ms);
        return Promise.resolve();
      },
    };
    const rig = makeStepRig({ scheduler });

    const outcome = await waitDelay(rig.ctx, 250);

    expect(outcome).toEqual({ kind: "continue" });
    expect(waited).toEqual([250]);
  });

  it("stops as soon as the turn is interrupted instead of waiting out the delay", async () => {
    const rig = makeStepRig({ scheduler: createScheduler({ stepDelayMs: 1, speedFactor: 1 }) });

    const waiting = waitDelay(rig.ctx, 600_000);
    rig.controller.abort();

    await expect(waiting).resolves.toEqual({ kind: "stopped" });
  });

  it("stops without waiting when the turn is already interrupted", async () => {
    const rig = makeStepRig({ scheduler: createScheduler({ stepDelayMs: 1, speedFactor: 1 }) });
    rig.controller.abort();

    await expect(waitDelay(rig.ctx, 600_000)).resolves.toEqual({ kind: "stopped" });
  });
});

describe("reportQuota", () => {
  it("reports the used share of the 5-hour window and leaves the weekly one alone", () => {
    const rig = makeStepRig();

    expect(reportQuota(rig.ctx, { type: "quota", usedPercent: 90 })).toEqual({ kind: "continue" });

    expect(rig.events).toMatchObject([
      {
        type: "quota.updated",
        usage: {
          profileId: "replay",
          windows: [
            { id: "five_hour", usedPercent: 90 },
            { id: "weekly", usedPercent: 30 },
          ],
          source: "live-event",
        },
      },
    ]);
  });
});
