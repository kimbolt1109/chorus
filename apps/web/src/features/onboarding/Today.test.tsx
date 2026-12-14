import type { ShellSnapshot } from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { Today } from "./Today";

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
});

beforeEach(() => {
  history.replaceState(null, "", "/");
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

function renderToday(shell: ShellSnapshot = createDemoData().shell) {
  const rig = rpcFixture();
  const newThread = vi.fn();
  act(() => rig.socket().open());
  render(
    <RpcProvider client={rig.client}>
      <Today shell={shell} newThread={newThread} newThreadShortcut="Mod+Alt+N" />
    </RpcProvider>,
  );
  return { ...rig, newThread, user: userEvent.setup() };
}

function answer(rig: ReturnType<typeof rpcFixture>, method: string, result: unknown): void {
  const request = rig.frames.findLast((frame) => frame.t === "req" && frame.method === method);
  if (request?.t !== "req") throw new Error("No " + method + " request was sent");
  act(() => rig.socket().receive({ t: "res", id: request.id, ok: true, result }));
}

describe("Today", () => {
  it("asks what the owner wants done in a composer that starts the request itself", async () => {
    const { newThread, user } = renderToday();

    expect(screen.getByRole("heading", { name: "What do you want done?", level: 1 })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "What do you want done?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mode: Solo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Project: chorus" })).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: /^More options/ }));
    expect(newThread).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Send later" }).getAttribute("href")).toBe("/timers");
  });

  it("gathers what needs the owner, with the thread that waits and the plan to review", async () => {
    const { shell } = createDemoData();
    const run = shell.teamRuns[0];
    if (!run) throw new Error("No demo team run");
    const { user } = renderToday({
      ...shell,
      teamRuns: [
        { ...run, id: "plan-run", goal: "Usage cutoffs", status: "awaiting_plan_approval" },
      ],
    });

    const needs = screen.getByRole("region", { name: /Needs you/ });
    expect(within(needs).getByText(/^The plan is ready: \d+ tasks$/)).toBeTruthy();
    expect(within(needs).getAllByRole("button", { name: /^Open / })).toHaveLength(3);
    await user.click(within(needs).getByRole("button", { name: "Review plan: Usage cutoffs" }));
    expect(location.pathname).toBe("/team/plan-run");
  });

  it("opens a thread from the whole row of Working now", async () => {
    const { user } = renderToday();

    const working = screen.getByRole("region", { name: /Working now/ });
    await user.click(within(working).getByRole("button", { name: "Tune the harbor map layout" }));
    expect(location.pathname).toBe("/t/harbor-layout");
  });

  it("leaves out a section with nothing in it, and Finished when nothing finished", () => {
    const { shell } = createDemoData();
    renderToday({
      ...shell,
      threads: shell.threads.map((thread) => ({ ...thread, status: "idle" as const })),
      teamRuns: [],
    });

    expect(screen.queryByRole("region", { name: /Needs you/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /Working now/ })).toBeNull();
    expect(screen.queryByRole("region", { name: /Finished since/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "What do you want done?" })).toBeTruthy();
  });

  it("lists threads that ran and stopped since the last visit", () => {
    const { shell } = createDemoData();
    localStorage.setItem("chorus.today.lastSeen", String(Date.now() - 6 * 3_600_000));
    renderToday({
      ...shell,
      threads: shell.threads.map((thread) =>
        thread.id === "device-tokens" ? { ...thread, lastRunId: "run-1" } : thread,
      ),
    });

    const finished = screen.getByRole("region", { name: /Finished since you were last here/ });
    expect(within(finished).getByText("Device tokens for the pairing flow")).toBeTruthy();
    expect(within(finished).getByText("2h ago")).toBeTruthy();
  });

  it("shows the timers and the week once the server answers, and nothing before", async () => {
    const rig = renderToday();
    expect(screen.queryByRole("heading", { name: "Timers" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "This week" })).toBeNull();

    const soon = new Date(Date.now() + 108 * 60_000).toISOString();
    answer(rig, "timers.list", {
      timers: [
        {
          id: "timer-1",
          message: "continue",
          targets: ["thread:backpressure"],
          trigger: { type: "in", delayMs: 3_600_000 },
          state: "scheduled",
          fireAt: soon,
          createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
          deliveredAt: null,
          deliveries: [],
          error: null,
        },
        {
          id: "timer-2",
          message: "already sent",
          targets: ["thread:backpressure"],
          trigger: { type: "in", delayMs: 3_600_000 },
          state: "sent",
          fireAt: null,
          createdAt: new Date().toISOString(),
          deliveredAt: new Date().toISOString(),
          deliveries: [],
          error: null,
        },
      ],
    });
    const empty = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      valueUsd: null,
    };
    answer(rig, "usage.summary", {
      range: "7d",
      generatedAt: new Date().toISOString(),
      totals: {
        ...empty,
        totalTokens: 412_600_000,
        valueUsd: 1284.4,
        sessions: 20,
        activeDays: 6,
        viaChorus: { ...empty, totalTokens: 140_284_000 },
      },
      bySource: [],
      byDay: [],
      byModel: [],
      byProject: [],
      unpricedModels: [],
      scan: { running: false, lastFinishedAt: null },
    });

    await waitFor(() => expect(screen.getByRole("heading", { name: "Timers" })).toBeTruthy());
    expect(screen.getByText("in 1h 48m")).toBeTruthy();
    expect(screen.queryByText(/already sent/)).toBeNull();
    expect(screen.getByRole("link", { name: "New timer" }).getAttribute("href")).toBe("/timers");
    await waitFor(() => expect(screen.getByRole("heading", { name: "This week" })).toBeTruthy());
    expect(screen.getByText("412,600,000 tokens")).toBeTruthy();
    expect(screen.getByText("$1,284 at API prices · 34% through Uriel")).toBeTruthy();
    expect(screen.getByText("Antigravity · Gemini pool")).toBeTruthy();
    // The number and its caption share one stack, so the caption's line box never sits on the
    // number (Today.css). Moving either line out of it brings the overlap back.
    const stack = screen.getByText("412,600,000 tokens").parentElement;
    expect(stack?.className).toBe("today-timer__text");
    expect(stack?.querySelector(".today-item__sub")?.textContent).toBe(
      "$1,284 at API prices · 34% through Uriel",
    );
  });
});
