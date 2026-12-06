import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { Dialog } from "./Dialog";
import { ToastProvider } from "./ToastProvider";
import { useToast } from "./useToast";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("announces queued toasts, dismisses info after five seconds, and keeps warnings", () => {
  vi.useFakeTimers();
  function Trigger() {
    const toast = useToast();
    return (
      <button
        onClick={() => {
          toast({ title: "Copied" });
          toast({ kind: "warning", title: "Approval needed" });
          toast({ title: "Checked" });
          toast({ kind: "success", title: "Merged" });
        }}
      >
        Notify
      </button>
    );
  }
  render(
    <ToastProvider>
      <Trigger />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  expect(screen.getByRole("status").textContent).toContain("Copied");
  expect(screen.queryByRole("button", { name: "Dismiss Merged" })).toBeNull();
  act(() => vi.advanceTimersByTime(5_000));
  expect(screen.queryByRole("button", { name: "Dismiss Copied" })).toBeNull();
  expect(screen.getByRole("button", { name: "Dismiss Approval needed" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Dismiss Merged" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss Approval needed" }));
  expect(screen.queryByRole("button", { name: "Dismiss Approval needed" })).toBeNull();
});

it("re-shows the same manual popover inside the modal with its notifications and live regions", () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "showPopover");
  const parents: Array<Element | null> = [];
  Object.defineProperty(HTMLElement.prototype, "showPopover", {
    configurable: true,
    value(this: HTMLElement) {
      parents.push(this.parentElement);
    },
  });
  function Trigger() {
    const [open, setOpen] = useState(false);
    const toast = useToast();
    return (
      <>
        <button onClick={() => setOpen(true)}>Open dialog</button>
        {open && (
          <Dialog title="Review" onDismiss={() => setOpen(false)}>
            <button onClick={() => toast({ title: "Copied" })}>Notify</button>
          </Dialog>
        )}
      </>
    );
  }
  try {
    render(
      <ToastProvider announcements={<p role="status" aria-label="Connection status" />}>
        <Trigger />
      </ToastProvider>,
    );
    const region = screen.getByRole("region", { name: "Notifications" });
    const connection = screen.getByRole("status", { name: "Connection status" });
    const popover = region.closest("[popover=manual]");
    expect(popover?.parentElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = screen.getByRole("dialog", { name: "Review" });
    expect(popover?.parentElement).toBe(dialog);
    expect(popover?.contains(connection)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Notify" }));
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Copied");
    expect(screen.getByRole("button", { name: "Dismiss Copied" })).toBeTruthy();
    const notify = screen.getByRole("button", { name: "Notify" });
    notify.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(notify);
    fireEvent.keyDown(notify, { key: "Escape" });
    expect(popover?.parentElement).toBe(document.body);
    expect(screen.getByRole("region", { name: "Notifications" })).toBe(region);
    expect(screen.getByRole("status", { name: "Connection status" })).toBe(connection);
    expect(parents).toEqual([document.body, dialog, document.body]);
  } finally {
    cleanup();
    if (original) Object.defineProperty(HTMLElement.prototype, "showPopover", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
  }
});
