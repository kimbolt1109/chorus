import type { Timer } from "@chorus/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { SendLaterButton } from "./SendLaterButton";
import { makeTimer, MINUTE } from "./timers.fixtures";

afterEach(cleanup);

async function mount(props: Partial<Parameters<typeof SendLaterButton>[0]> = {}) {
  const fixture = rpcFixture();
  const onScheduled = vi.fn<(timer: Timer) => void>();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>
        <SendLaterButton threadId="t1" text="continue" onScheduled={onScheduled} {...props} />
      </ToastProvider>
    </RpcProvider>,
  );
  await act(async () => {
    fixture.socket().open();
  });
  const user = userEvent.setup();
  const create = () =>
    fixture.frames.findLast((frame) => frame.t === "req" && frame.method === "timers.create") as
      Extract<(typeof fixture.frames)[number], { t: "req" }> | undefined;
  return { ...fixture, user, onScheduled, create };
}

describe("SendLaterButton", () => {
  it("is a clock button that opens a small popover and closes on Escape", async () => {
    const { user } = await mount();
    const button = screen.getByRole("button", { name: "Send later" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Send later" })).toBeTruthy();
    expect(screen.getByText('"continue"')).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Send later" })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("schedules the composer's text to this thread after a delay", async () => {
    const { user, create, socket, onScheduled } = await mount({ text: "keep going" });
    let focusedWhenTold: Element | null = null;
    onScheduled.mockImplementation(() => {
      focusedWhenTold = document.activeElement;
    });
    await user.click(screen.getByRole("button", { name: "Send later" }));
    const delay = screen.getByLabelText("Delay");
    await user.clear(delay);
    await user.type(delay, "45");
    await user.click(screen.getByRole("button", { name: "Schedule" }));

    const request = create();
    expect(request?.params).toEqual({
      message: "keep going",
      targets: ["thread:t1"],
      trigger: { type: "in", delayMs: 45 * MINUTE },
    });
    const created = makeTimer({ id: "new", message: "keep going" });
    await act(async () => {
      socket().receive({ t: "res", id: request?.id ?? 0, ok: true, result: created });
    });
    expect(onScheduled).toHaveBeenCalledWith(created);
    expect(focusedWhenTold).toBe(screen.getByRole("button", { name: "Send later" }));
    expect(screen.queryByRole("dialog", { name: "Send later" })).toBeNull();
  });

  it("schedules at a clock time", async () => {
    const { user, create } = await mount();
    await user.click(screen.getByRole("button", { name: "Send later" }));
    await user.click(screen.getByRole("button", { name: "At a time" }));
    const time = screen.getByLabelText("Time, 24-hour");
    await user.clear(time);
    await user.type(time, "9:05");
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    expect(create()?.params).toEqual({
      message: "continue",
      targets: ["thread:t1"],
      trigger: { type: "at", time: "09:05" },
    });
  });

  it("has nothing to schedule while the composer is empty", async () => {
    const { user, create } = await mount({ text: "   " });
    await user.click(screen.getByRole("button", { name: "Send later" }));
    expect(screen.getByText(/Write a message first/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Schedule" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(create()).toBeUndefined();
  });

  it("says why a message cannot be scheduled, and shows the owner's own part of it", async () => {
    const { user } = await mount({
      text: "x".repeat(20_001),
      preview: "Fix the comments",
      remarks: ["Goes with 9 review comments."],
    });
    await user.click(screen.getByRole("button", { name: "Send later" }));
    expect(screen.getByText('"Fix the comments"')).toBeTruthy();
    expect(screen.getByText("Goes with 9 review comments.")).toBeTruthy();
    expect(screen.getByText("The message is too long.")).toBeTruthy();
    expect(screen.queryByText(/^Sends/)).toBeNull();
  });

  it("shows the server's reason and stays open when scheduling fails", async () => {
    const { user, create, socket, onScheduled } = await mount();
    await user.click(screen.getByRole("button", { name: "Send later" }));
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    const request = create();
    await act(async () => {
      socket().receive({
        t: "err",
        id: request?.id ?? 0,
        error: { code: "validation", message: "That target is gone" },
      });
    });
    expect(screen.getByRole("alert").textContent).toContain("That target is gone");
    expect(screen.getByRole("dialog", { name: "Send later" })).toBeTruthy();
    expect(onScheduled).not.toHaveBeenCalled();
  });

  // A browser takes the focus off a button that gets disabled, and a bare Y on the page answers an
  // open approval. jsdom leaves the focus there, so this looks for the text field that must have it.
  it.each([
    ["After a delay", "Delay"],
    ["At a time", "Time, 24-hour"],
  ])("keeps the focus in a text field until it is scheduled: %s", async (when, label) => {
    const { user, create, socket } = await mount();
    await user.click(screen.getByRole("button", { name: "Send later" }));
    await user.click(screen.getByRole("button", { name: when }));
    const field = screen.getByLabelText<HTMLInputElement>(label);
    const before = field.value;
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    expect(document.activeElement).toBe(field);
    await user.keyboard("yes");
    expect(field.value).toBe(before);

    await act(async () => {
      socket().receive({
        t: "err",
        id: create()?.id ?? 0,
        error: { code: "internal", message: "The database is locked" },
      });
    });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(document.activeElement).toBe(field);
    await user.keyboard("{Backspace}");
    expect(field.value).not.toBe(before);
  });

  it("closes when the owner clicks outside it", async () => {
    const { user } = await mount();
    await user.click(screen.getByRole("button", { name: "Send later" }));
    await user.click(document.body);
    expect(screen.queryByRole("dialog", { name: "Send later" })).toBeNull();
  });

  it("can be disabled", async () => {
    await mount({ disabled: true });
    expect((screen.getByRole("button", { name: "Send later" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
