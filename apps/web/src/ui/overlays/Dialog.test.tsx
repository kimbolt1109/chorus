import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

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
