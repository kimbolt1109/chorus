import type { Timer } from "@chorus/core";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HOUR, MINUTE, makeTimer, mountWithServer, TARGETS } from "./timers.fixtures";
import { TimersPage } from "./TimersPage";
import { REFRESH_INTERVAL_MS } from "./useTimers";

const SCHEDULED = makeTimer({ id: "s1", message: "continue" });
const PARTIAL = makeTimer({
  id: "p1",
  message: "pull main, then run pnpm test",
  targets: ["orca_terminal:b", "chorus_terminal:a"],
  state: "partial",
  fireAt: new Date(Date.now() - HOUR).toISOString(),
  deliveredAt: new Date(Date.now() - HOUR).toISOString(),
  deliveries: [
    { handle: "orca_terminal:b", status: "sent", error: null },
    { handle: "chorus_terminal:a", status: "failed", error: "The terminal was closed" },
  ],
  error: "1 of 2 targets did not get it",
});
const SENT = makeTimer({
  id: "h1",
  message: "run the nightly checks",
  state: "sent",
  deliveredAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  deliveries: [{ handle: "thread:t1", status: "sent", error: null }],
});
const CANCELLED = makeTimer({
  id: "h2",
  message: "check the CI run",
  state: "cancelled",
  fireAt: new Date(Date.now() - 3 * HOUR).toISOString(),
});

function server(timers: Timer[] = [SCHEDULED, PARTIAL, SENT, CANCELLED]) {
  return {
    "timers.list": () => ({ timers }),
    "timers.targets": () => ({ targets: TARGETS }),
    "timers.cancel": (params: unknown) => ({
      ...(timers.find((timer) => timer.id === (params as { id: string }).id) ?? SCHEDULED),
      state: "cancelled",
    }),
    "timers.cancelAll": () => ({ cancelled: 1 }),
    "timers.retry": () => ({ ...PARTIAL, state: "sent" }),
    "timers.sendNow": () => ({ ...SCHEDULED, id: "now1", state: "sent" }),
    "timers.create": () => SCHEDULED,
    "timers.focusTarget": () => ({}),
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TimersPage", () => {
  it("lists what is scheduled, what needs a look, and the history", async () => {
    await mountWithServer(<TimersPage />, server());
    expect(screen.getByRole("heading", { name: "Timers" })).toBeTruthy();
    expect(screen.getByRole("region", { name: /Upcoming/ })).toBeTruthy();
    const look = screen.getByRole("region", { name: /Needs a look/ });
    const results = within(look).getByRole("list", { name: "Results per target" });
    expect(within(results).getByText("The terminal was closed")).toBeTruthy();
    expect(within(results).getByText("Failed")).toBeTruthy();
    const history = screen.getByRole("region", { name: "History" });
    expect(within(history).getByText('"run the nightly checks"')).toBeTruthy();
    expect(within(history).getByText(/Cancelled before it was due/)).toBeTruthy();
  });

  it("cancels one timer", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.click(screen.getByRole("button", { name: 'Cancel: "continue"' }));
    await view.settle();
    expect(view.requests("timers.cancel").map((request) => request.params)).toEqual([{ id: "s1" }]);
  });

  it("asks inside the page before cancelling all, and never opens a browser dialog", async () => {
    const confirm = vi.fn();
    const alert = vi.fn();
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("alert", alert);
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.click(screen.getByRole("button", { name: "Cancel all" }));
    const question = screen.getByRole("group", { name: "Cancel all timers" });
    expect(within(question).getByText(/Cancel the scheduled timer\?/)).toBeTruthy();

    await userEvent.click(within(question).getByRole("button", { name: "Keep them" }));
    expect(view.requests("timers.cancelAll")).toHaveLength(0);
    expect(screen.queryByRole("group", { name: "Cancel all timers" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Cancel all" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel timers" }));
    await view.settle();
    expect(view.requests("timers.cancelAll")).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it("retries a timer that needs a look", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.click(
      screen.getByRole("button", { name: 'Retry: "pull main, then run pnpm test"' }),
    );
    await view.settle();
    expect(view.requests("timers.retry").map((request) => request.params)).toEqual([{ id: "p1" }]);
  });

  it("brings a connected outside terminal to the front from its result row", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.click(screen.getByRole("button", { name: /feat\/export in Orca/ }));
    await view.settle();
    expect(view.requests("timers.focusTarget").map((request) => request.params)).toEqual([
      { handle: "orca_terminal:b" },
    ]);
  });

  it("sends a scheduled timer now and takes it off the schedule", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.click(screen.getByRole("button", { name: 'Send now: "continue"' }));
    await view.settle();
    expect(view.requests("timers.sendNow").map((request) => request.params)).toEqual([
      { message: "continue", targets: ["thread:t1"] },
    ]);
    expect(view.requests("timers.cancel").map((request) => request.params)).toEqual([{ id: "s1" }]);
  });

  it("explains an empty schedule", async () => {
    await mountWithServer(<TimersPage />, server([]));
    expect(screen.getByText(/Nothing is scheduled/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel all" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Needs a look/ })).toBeNull();
  });

  it("shows why the list could not be read and tries again", async () => {
    let fail = true;
    const view = await mountWithServer(<TimersPage />, {
      ...server(),
      "timers.list": () => {
        if (fail) throw new Error("The server is busy");
        return { timers: [SCHEDULED] };
      },
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("The server is busy");

    fail = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await view.settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText('"continue"')).toBeTruthy();
  });
});

describe("the new timer form", () => {
  it("keeps Set timer disabled until there is a message and a target", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    const set = screen.getByRole("button", { name: "Set timer" }) as HTMLButtonElement;
    expect(set.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Message"), "pnpm test ledger");
    expect(set.disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /Terminal 1/ }));
    expect(set.disabled).toBe(false);
    expect(screen.getAllByText(/Sends (today|tomorrow) at/).length).toBeGreaterThan(0);
    expect(view.requests("timers.create")).toHaveLength(0);
  });

  it("sets a clock-time timer for the ticked targets", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.type(screen.getByLabelText("Message"), "pnpm test ledger");
    await userEvent.click(screen.getByRole("checkbox", { name: /Terminal 1/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /feat\/export/ }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    const time = screen.getByLabelText("Time, 24-hour");
    await userEvent.clear(time);
    await userEvent.type(time, "17:45");
    await userEvent.click(screen.getByRole("button", { name: "Set timer" }));
    await view.settle();
    expect(view.requests("timers.create").map((request) => request.params)).toEqual([
      {
        message: "pnpm test ledger",
        targets: ["chorus_terminal:a", "orca_terminal:b"],
        trigger: { type: "at", time: "17:45" },
      },
    ]);
  });

  it("sets a delay in the chosen unit", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.type(screen.getByLabelText("Message"), "continue");
    await userEvent.click(screen.getByRole("checkbox", { name: /Fix rounding/ }));
    await userEvent.click(screen.getByRole("button", { name: "After a delay" }));
    const delay = screen.getByLabelText("Delay");
    await userEvent.clear(delay);
    await userEvent.type(delay, "2");
    await userEvent.click(screen.getByRole("button", { name: "Hours" }));
    await userEvent.click(screen.getByRole("button", { name: "Set timer" }));
    await view.settle();
    expect(view.requests("timers.create").map((request) => request.params)).toEqual([
      {
        message: "continue",
        targets: ["thread:t1"],
        trigger: { type: "in", delayMs: 2 * HOUR },
      },
    ]);
  });

  it("waits for a provider's limit to reset", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.type(screen.getByLabelText("Message"), "continue");
    await userEvent.click(screen.getByRole("checkbox", { name: /Fix rounding/ }));
    await userEvent.click(screen.getByRole("button", { name: "Limit resets" }));
    const limits = screen.getByRole("radiogroup", { name: "Limit" });
    const codex = within(limits).getByRole("radio", { name: /Codex/ });
    await userEvent.click(codex);
    await userEvent.click(screen.getByRole("button", { name: "Set timer" }));
    await view.settle();
    expect(view.requests("timers.create").map((request) => request.params)).toEqual([
      {
        message: "continue",
        targets: ["thread:t1"],
        trigger: { type: "limit_reset", profileId: "codex" },
      },
    ]);
  });

  it("sends a message now without scheduling it", async () => {
    const view = await mountWithServer(<TimersPage />, server());
    await userEvent.type(screen.getByLabelText("Message"), "ping");
    await userEvent.click(screen.getByRole("checkbox", { name: /Terminal 1/ }));
    await userEvent.click(screen.getByRole("button", { name: "Send now" }));
    await view.settle();
    expect(view.requests("timers.sendNow").map((request) => request.params)).toEqual([
      { message: "ping", targets: ["chorus_terminal:a"] },
    ]);
    expect(view.requests("timers.create")).toHaveLength(0);
  });
});

describe("clocks", () => {
  it("reads again every 15 seconds and clears every interval on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const view = await mountWithServer(<TimersPage />, server());
    const reads = view.requests("timers.list").length;

    await act(async () => {
      vi.advanceTimersByTime(REFRESH_INTERVAL_MS);
    });
    await view.settle();
    expect(view.requests("timers.list").length).toBeGreaterThan(reads);

    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("moves a countdown on every second", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    await mountWithServer(<TimersPage />, server());
    const section = screen.getByRole("region", { name: /Upcoming/ });
    const before = within(section).getByText(/^in \d+m$/).textContent;
    await act(async () => {
      vi.advanceTimersByTime(5 * MINUTE);
    });
    const after = within(section).getByText(/^in \d+m$/).textContent;
    expect(after).not.toBe(before);
  });
});
