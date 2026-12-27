import type { RpcParams, ScheduleDestination } from "@chorus/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createAutomationRig, type AutomationRig } from "@tests/support/automation.js";
import { aProject } from "@tests/support/entities.js";

let rig: AutomationRig;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-04T18:00:00.000Z") });
  rig = createAutomationRig();
});

afterEach(async () => {
  await rig.schedules.shutdown();
  rig.streams.store.close();
  vi.useRealTimers();
});

const task = (
  extra: Partial<RpcParams<"schedules.save">["task"]> = {},
): RpcParams<"schedules.save"> => ({
  task: {
    name: "Nightly",
    projectId: aProject().id,
    prompt: "Look around",
    modelRef: { profileId: "claude-main", model: "opus" },
    mode: "ask",
    schedule: { kind: "daily", time: "03:00" },
    destination: "new_thread",
    enabled: true,
    ...extra,
  },
});

async function threadOf(params: RpcParams<"schedules.save">) {
  const saved = await rig.schedules.save(params);
  const { threadId } = await rig.schedules.runNow({ taskId: saved.id });
  return rig.streams.store.getThread(threadId ?? "");
}

it.each<ScheduleDestination>(["new_thread", "continue_thread", "fresh_session"])(
  "creates a light thread for a light task that goes to a %s",
  async (destination) => {
    expect((await threadOf(task({ destination, light: true })))?.light).toBe(true);
    expect((await threadOf(task({ destination })))?.light).toBeUndefined();
  },
);

it("stays light when a client that does not know the setting saves the task", async () => {
  const saved = await rig.schedules.save(task({ light: true }));
  const renamed = await rig.schedules.save(task({ id: saved.id, name: "Renamed" }));
  expect(renamed).toMatchObject({ name: "Renamed", light: true });

  const full = await rig.schedules.save(task({ id: saved.id, light: false }));
  expect(full.light).toBe(false);
});
