import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { Dialog } from "./Dialog";
afterEach(cleanup);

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

it("restores focus to main when dismissal removes the original trigger", async () => {
  function Workspace() {
    const [stage, setStage] = useState<"ready" | "open" | "finished">("ready");
    return (
      <main tabIndex={-1}>
        {stage !== "finished" && <button onClick={() => setStage("open")}>Open dialog</button>}
        {stage === "open" && (
          <Dialog title="Review" onDismiss={() => setStage("finished")}>
            <button>Review changes</button>
          </Dialog>
        )}
      </main>
    );
  }
  const user = userEvent.setup();
  render(<Workspace />);
  await user.click(screen.getByRole("button", { name: "Open dialog" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open dialog" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("main"));
});

it("keeps Tab inside a nested dialog and dismisses only that dialog on Escape", async () => {
  const dismissOuter = vi.fn();
  const dismissInner = vi.fn();
  function Nested() {
    return (
      <Dialog title="Outer" onDismiss={dismissOuter}>
        <button>Outer action</button>
        <Dialog title="Inner" onDismiss={dismissInner}>
          <button>Inner one</button>
          <button>Inner two</button>
        </Dialog>
      </Dialog>
    );
  }
  const user = userEvent.setup();
  render(<Nested />);
  const one = screen.getByRole("button", { name: "Inner one" });
  const two = screen.getByRole("button", { name: "Inner two" });
  one.focus();
  await user.tab();
  expect(document.activeElement).toBe(two);

  fireEvent.keyDown(two, { key: "Escape" });
  expect(dismissInner).toHaveBeenCalledOnce();
  expect(dismissOuter).not.toHaveBeenCalled();
});

it("lets a keystroke typed in a dialog reach the window listener", () => {
  const seen = vi.fn();
  window.addEventListener("keydown", seen);
  render(
    <Dialog title="Confirm" onDismiss={() => undefined}>
      <button>Go</button>
    </Dialog>,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "Go" }), { key: "k", ctrlKey: true });
  window.removeEventListener("keydown", seen);
  expect(seen).toHaveBeenCalledOnce();
});
