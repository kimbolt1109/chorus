import type { Thread } from "@chorus/core";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountWithShell, resetApp } from "@/app/App.fixtures";

/** Every row draws one options button, so its draws count the draws of the row. */
const drawn = vi.hoisted(() => [] as string[]);
vi.mock("@/ui/controls/IconButton", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/ui/controls/IconButton")>();
  return {
    IconButton: (props: Parameters<typeof original.IconButton>[0]) => {
      drawn.push(props.label);
      return original.IconButton(props);
    },
  };
});

const OPTIONS = "Thread options: ";

function mountSidebar(change: (threads: Thread[]) => Thread[] = (threads) => threads) {
  const app = mountWithShell();
  let seq = 1;
  const shellSub = app.frames.findLast(
    (frame) => frame.t === "sub" && frame.topic.kind === "shell",
  );
  if (shellSub?.t !== "sub") throw new Error("Nothing has subscribed to the shell");
  const sub = shellSub.id;
  const upsert = (thread: Thread) =>
    act(() => {
      seq += 1;
      app.socket().receive({ t: "ev", sub, seq, event: { type: "thread.upserted", thread } });
    });
  const threads = change(app.shell.threads);
  threads.forEach((thread, index) => {
    if (thread !== app.shell.threads[index]) upsert(thread);
  });
  const find = (id: string): Thread => {
    const thread = threads.find((entry) => entry.id === id);
    if (thread === undefined) throw new Error(`No demo thread ${id}`);
    return thread;
  };
  const nav = screen.getByRole("navigation", { name: "Threads and team runs" });
  const row = (id: string) => nav.querySelector<HTMLElement>(`[data-thread-id="${id}"]`);
  const link = (id: string) => {
    const element = row(id)?.querySelector("a");
    if (!element) throw new Error(`No row for ${id}`);
    return element;
  };
  const sent = (method: string) => {
    const request = app.frames.findLast((frame) => frame.t === "req" && frame.method === method);
    return request?.t === "req" ? request.params : undefined;
  };
  drawn.length = 0;
  return { ...app, nav, upsert, find, row, link, sent };
}

const settleAll =
  (...ids: string[]) =>
  (threads: Thread[]) =>
    threads.map((thread) =>
      ids.includes(thread.id) ? { ...thread, lifecycle: "settled" as const } : thread,
    );

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetApp();
});

describe("which sidebar rows are drawn", () => {
  it("draws only the row of the thread that changed", () => {
    const { find, upsert, row } = mountSidebar();
    upsert({ ...find("replay-harness"), title: "Replay harness, second try" });

    expect(row("replay-harness")?.textContent).toContain("Replay harness, second try");
    expect(new Set(drawn.filter((label) => label.startsWith(OPTIONS)))).toEqual(
      new Set([`${OPTIONS}Replay harness, second try`]),
    );
  });

  it("draws no other row when an action on one can be undone", async () => {
    const { user, nav, find, frames, socket } = mountSidebar();
    const label = `${OPTIONS}Device tokens for the pairing flow`;
    await user.click(within(nav).getByRole("button", { name: label }));
    await user.click(within(nav).getByRole("menuitem", { name: "Settle" }));
    const request = frames.findLast(
      (frame) => frame.t === "req" && frame.method === "threads.update",
    );
    if (request?.t !== "req") throw new Error("expected the thread to be settled");
    const settled = { ...find("device-tokens"), lifecycle: "settled" };
    drawn.length = 0;
    await act(async () => {
      socket().receive({ t: "res", id: request.id, ok: true, result: settled });
    });

    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(drawn.filter((entry) => entry.startsWith(OPTIONS) && entry !== label)).toEqual([]);
  });

  it("draws a row again when its own age changes, not on every tick of the clock", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { find, row } = mountSidebar();
    const idle = find("device-tokens");
    expect(row(idle.id)?.querySelector("time")?.textContent).toContain("2h");

    act(() => vi.advanceTimersByTime(60_000));
    expect(drawn.filter((label) => label.startsWith(OPTIONS))).toEqual([]);

    act(() => vi.advanceTimersByTime(3_600_000));
    expect(row(idle.id)?.querySelector("time")?.textContent).toContain("3h");
  });

  it("builds the rows of a closed section only once it is opened", async () => {
    const { user, nav, row } = mountSidebar(settleAll("checkpoint-ref"));
    const settled = within(nav).getByRole("button", { name: /^Settled/ });
    expect(settled.textContent).toContain("1");
    expect(row("checkpoint-ref")).toBeNull();
    // The second project starts closed.
    const second = within(nav).getByRole("button", { name: "ledgerline" });
    expect(second.getAttribute("aria-expanded")).toBe("false");
    expect(row("ledger-import")).toBeNull();

    await user.click(settled);
    await user.click(second);
    expect(row("checkpoint-ref")).not.toBeNull();
    expect(row("ledger-import")).not.toBeNull();
  });
});

describe("acting on a row after the list has changed", () => {
  it("reorders by the order on screen now", () => {
    const { find, upsert, link, sent } = mountSidebar();
    // The list is newest first, so this moves the oldest thread of the project to the top.
    upsert({ ...find("checkpoint-ref"), updatedAt: new Date().toISOString() });
    const dataTransfer = { effectAllowed: "", dropEffect: "", setData: vi.fn() };
    fireEvent.dragStart(link("device-tokens"), { dataTransfer });
    fireEvent.dragOver(link("checkpoint-ref"), { dataTransfer });
    fireEvent.drop(link("checkpoint-ref"), { dataTransfer });

    expect(sent("threads.reorder")).toEqual({
      threadIds: ["device-tokens", "checkpoint-ref", "backpressure", "replay-harness"],
    });
  });

  it("marks the row being dragged and the one under it, and clears both at the end", () => {
    const { link, row } = mountSidebar();
    const dataTransfer = { effectAllowed: "", dropEffect: "", setData: vi.fn() };
    fireEvent.dragStart(link("device-tokens"), { dataTransfer });
    fireEvent.dragOver(link("checkpoint-ref"), { dataTransfer });
    expect(row("device-tokens")?.dataset.dragging).toBe("true");
    expect(row("checkpoint-ref")?.dataset.over).toBe("true");
    fireEvent.dragEnd(link("device-tokens"));
    expect(row("device-tokens")?.dataset.dragging).toBeUndefined();
    expect(row("checkpoint-ref")?.dataset.over).toBeUndefined();
  });

  it("walks the rows with the arrow keys, renames with F2 and opens the menu with Shift+F10", async () => {
    const { user, link, nav } = mountSidebar();
    act(() => link("device-tokens").focus());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(link("checkpoint-ref"));

    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(within(nav).getByRole("menu", { name: "Thread actions" })).toBeTruthy();
    await user.keyboard("{Escape}");

    act(() => link("checkpoint-ref").focus());
    await user.keyboard("{F2}");
    const rename = screen.getByRole("dialog");
    expect(within(rename).getByDisplayValue("Flaky checkpoint ref test")).toBeTruthy();
  });

  it("reopens a settled thread from its row", async () => {
    const { user, nav, sent } = mountSidebar(settleAll("checkpoint-ref"));
    await user.click(within(nav).getByRole("button", { name: /^Settled/ }));
    await user.click(within(nav).getByRole("button", { name: "Reopen" }));
    expect(sent("threads.update")).toEqual({
      threadId: "checkpoint-ref",
      patch: { lifecycle: "active", snoozedUntil: null },
    });
  });

  it("offers the projects there are now when a thread is moved", async () => {
    const { user, nav } = mountSidebar();
    await user.click(
      within(nav).getByRole("button", { name: `${OPTIONS}Device tokens for the pairing flow` }),
    );
    await user.click(within(nav).getByRole("menuitem", { name: "Move to project…" }));
    const target = screen.getByLabelText("Target project");
    expect(
      within(target)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["ledgerline", "harbor-site"]);
  });
});
