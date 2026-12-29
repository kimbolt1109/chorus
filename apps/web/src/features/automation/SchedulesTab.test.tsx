import type { ScheduledTask } from "@chorus/core";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { SchedulesTab } from "./SchedulesTab";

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
  lastRunAt: AT,
  nextRunAt: null,
  createdAt: AT,
  updatedAt: AT,
};

describe("a scheduled task whose last run failed", () => {
  it("says so on its row, with the reason and the way to the thread", () => {
    const { shell } = createDemoData();
    const [thread] = shell.threads;
    if (thread === undefined) throw new Error("The demo has no thread");
    const failure = { class: "unknown" as const, message: "No such mode", retryable: false };
    const { client } = rpcFixture();
    render(
      <SchedulesTab
        schedules={[TASK, { ...TASK, id: "task-2", name: "Weekly check" }]}
        deliveries={[
          {
            id: "d1",
            taskId: TASK.id,
            triggerKind: "timer",
            status: "started",
            threadId: "t1",
            runId: "r1",
            note: null,
            at: AT,
          },
        ]}
        threads={[{ ...thread, id: "t1", lastRunId: "r1", lastError: failure }]}
        projects={shell.projects}
        providers={shell.providers}
        client={client}
        toast={vi.fn()}
      />,
    );
    client.close();

    const row = (name: string) => screen.getByRole("heading", { name }).closest("article")!;
    expect(row("Nightly check").textContent).toContain("Last run failed: No such mode");
    const link = within(row("Nightly check")).getByRole("link", { name: "Open thread" });
    expect(link.getAttribute("href")).toBe("/t/t1");
    expect(row("Weekly check").textContent).not.toContain("failed");
  });
});
