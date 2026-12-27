import type { ScheduledTask } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { ScheduleEditorDialog } from "./ScheduleEditorDialog";

afterEach(cleanup);

const AT = "2026-12-26T02:00:00.000Z";

const TASK: ScheduledTask = {
  id: "task-1",
  name: "Nightly check",
  projectId: "chorus",
  prompt: "Check the build",
  modelRef: { profileId: "claude", model: "opus-5.5" },
  mode: "plan",
  schedule: { kind: "daily", time: "02:00" },
  destination: "new_thread",
  targetThreadId: null,
  enabled: true,
  lastRunAt: null,
  nextRunAt: null,
  createdAt: AT,
  updatedAt: AT,
};

function mount(task: ScheduledTask) {
  const rig = rpcFixture();
  const { shell } = createDemoData();
  act(() => rig.socket().open());
  render(
    <ScheduleEditorDialog
      task={task}
      projects={shell.projects}
      providers={shell.providers}
      client={rig.client}
      toast={vi.fn()}
      close={vi.fn()}
    />,
  );
  const save = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Save scheduled task" }));
    return rig.frames.findLast((frame) => frame.t === "req" && frame.method === "schedules.save");
  };
  return { save };
}

const lightSwitch = () => screen.queryByRole("switch", { name: /^Light threads/ });

describe("ScheduleEditorDialog", () => {
  it("lets a scheduled task start light threads", async () => {
    const { save } = mount(TASK);
    expect(lightSwitch()?.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(lightSwitch()!);
    expect(await save()).toMatchObject({ params: { task: { id: "task-1", light: true } } });
  });

  it("keeps the choice while the task uses a provider without a light mode", async () => {
    const { save } = mount({ ...TASK, light: true });
    expect(lightSwitch()?.getAttribute("aria-checked")).toBe("true");
    await userEvent.selectOptions(screen.getByLabelText("Provider"), "agy");
    expect(lightSwitch()).toBeNull();
    expect(await save()).toMatchObject({ params: { task: { light: true } } });
  });
});
