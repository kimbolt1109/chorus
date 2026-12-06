import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { Dialog } from "./Dialog";
import { ToastProvider } from "./ToastProvider";
import { Tooltip } from "./Tooltip";
import { useToast } from "./useToast";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("traps tab focus in a modal, closes on Escape, and restores trigger focus", async () => {
  function Modal() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Show dialog</button>
        <button>Background control</button>
        {open && (
          <Dialog title="Confirm" onDismiss={() => setOpen(false)}>
            <button>First action</button>
            <button>Last action</button>
          </Dialog>
        )}
      </>
    );
  }
  const user = userEvent.setup();
  render(<Modal />);
  const trigger = screen.getByRole("button", { name: "Show dialog" });
  await user.click(trigger);
  const first = screen.getByRole("button", { name: "First action" });
  const last = screen.getByRole("button", { name: "Last action" });
  expect(document.activeElement).toBe(first);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(last);
  await user.tab();
  expect(document.activeElement).toBe(first);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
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

it("associates a tooltip with its keyboard-focusable trigger", () => {
  render(
    <Tooltip content="View changes">
      <button>Diff</button>
    </Tooltip>,
  );
  const button = screen.getByRole("button", { name: "Diff" });
  const tooltip = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  expect(tooltip?.getAttribute("role")).toBe("tooltip");
  expect(tooltip?.textContent).toBe("View changes");
});
