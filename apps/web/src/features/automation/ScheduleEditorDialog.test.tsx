import type { ProviderEntry, ScheduledTask } from "@chorus/core";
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

function mount(
  task: ScheduledTask | null,
  change: (providers: ProviderEntry[]) => ProviderEntry[] = (providers) => providers,
) {
  const rig = rpcFixture();
  const { shell } = createDemoData();
  act(() => rig.socket().open());
  render(
    <ScheduleEditorDialog
      task={task}
      projects={shell.projects}
      providers={change(shell.providers)}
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

  /** Antigravity as it is on a PC without it: first in the list, not installed, no Plan mode. */
  const withoutAntigravity = (providers: ProviderEntry[]): ProviderEntry[] => {
    const isAntigravity = ({ profile }: ProviderEntry) => profile.id === "agy";
    const missing = providers.filter(isAntigravity).map((entry): ProviderEntry => ({
      ...entry,
      capabilities: { ...entry.capabilities, permissionModes: ["ask", "full"] },
      status: entry.status && { ...entry.status, installed: false, models: [] },
    }));
    return [...missing, ...providers.filter((entry) => !isAntigravity(entry))];
  };

  it("starts a new task on a tool that is installed", async () => {
    const { save } = mount(null, withoutAntigravity);
    await userEvent.type(screen.getByLabelText("Name"), "Nightly");
    await userEvent.type(screen.getByLabelText("Prompt"), "Check the build");
    expect(await save()).toMatchObject({
      params: { task: { modelRef: { profileId: "claude" }, mode: "plan" } },
    });
  });

  it("offers only the modes of the chosen tool, and its model", async () => {
    const { save } = mount(TASK, withoutAntigravity);
    await userEvent.selectOptions(screen.getByLabelText("Provider"), "agy");
    const mode = screen.getByLabelText<HTMLSelectElement>("Mode");
    expect([...mode.options].map(({ value }) => value)).toEqual(["ask", "full"]);
    expect(await save()).toMatchObject({
      params: { task: { modelRef: { profileId: "agy", model: "default" }, mode: "ask" } },
    });
  });
});
