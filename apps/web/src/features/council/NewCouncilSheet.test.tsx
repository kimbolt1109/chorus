import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { councilFixture, mountCouncil } from "./council.fixtures";
import { NewCouncilSheet } from "./NewCouncilSheet";

// These tests drive a dialog through several steps; a busy machine must not time them out.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

async function openSheet(onClose = vi.fn()) {
  const user = userEvent.setup();
  const room = await mountCouncil(<NewCouncilSheet onClose={onClose} />);
  await room.feedShell();
  const sheet = screen.getByRole("dialog", { name: "New council" });
  return { user, room, sheet: within(sheet), onClose };
}

describe("New council", () => {
  it("keeps Start disabled until there is a question", async () => {
    const { sheet } = await openSheet();
    const start = sheet.getByRole("button", { name: "Start council" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.change(sheet.getByLabelText("Question"), { target: { value: "Which queue?" } });
    expect(start.disabled).toBe(false);
  });

  it("lists the four formats and explains the chosen one", async () => {
    const { user, sheet } = await openSheet();
    const formats = sheet.getByRole("group", { name: "Format" });
    expect(
      within(formats)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Quick poll", "Council", "Debate", "Fugu"]);
    expect(
      within(formats).getByRole("button", { name: "Council" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      sheet.getByText("Blind answers, an anonymous cross-check, then the chair decides."),
    ).toBeTruthy();

    await user.click(within(formats).getByRole("button", { name: "Fugu" }));
    expect(within(formats).getByRole("button", { name: "Fugu" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(sheet.getByText(/^Splits the question, collects blind answers/)).toBeTruthy();
  });

  it("shows each group's readiness and gives the reason a group cannot run", async () => {
    const { sheet } = await openSheet();
    const groups = within(sheet.getByRole("radiogroup", { name: "Group" }));
    const balanced = groups.getByRole("radio", { name: /Balanced/ });
    expect(balanced.getAttribute("aria-checked")).toBe("true");
    expect(within(balanced).getByText("Ready")).toBeTruthy();
    expect(within(balanced).getByText("Chair Claude Opus 5.5 · 3 voices")).toBeTruthy();

    const economy = groups.getByRole("radio", { name: /Economy/ });
    expect(economy.getAttribute("aria-disabled")).toBe("true");
    expect(within(economy).getByText("Needs at least two available voice models.")).toBeTruthy();
    expect(within(economy).queryByText("Ready")).toBeNull();
  });

  it("does not select a group that cannot run", async () => {
    const { user, sheet } = await openSheet();
    const groups = within(sheet.getByRole("radiogroup", { name: "Group" }));
    await user.click(groups.getByRole("radio", { name: /Economy/ }));
    expect(groups.getByRole("radio", { name: /Balanced/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(groups.getByRole("radio", { name: /Thorough/ }));
    expect(groups.getByRole("radio", { name: /Thorough/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("shows the turns each tool will spend, with its current limit", async () => {
    const { user, sheet } = await openSheet();
    await user.click(sheet.getByRole("button", { name: "Fugu" }));
    const field = within(
      sheet.getByText("What this will use").closest(".council-field") as HTMLElement,
    );
    expect(field.getByText("Claude · 4 turns")).toBeTruthy();
    expect(field.getByText("62%")).toBeTruthy();
    expect(field.getByText("Codex · 2 turns")).toBeTruthy();
    expect(field.getByText("Antigravity · 2 turns")).toBeTruthy();
    expect(field.getByText("84%").className).toContain("council-limit__pct");
    expect(field.getByText("OpenCode · 1 turn")).toBeTruthy();
    expect(field.getByText("One pass. If verification fails, Fugu runs one more.")).toBeTruthy();
  });

  it("starts the council with the question, format, group and project, then opens the room", async () => {
    const { user, room, sheet, onClose } = await openSheet();
    fireEvent.change(sheet.getByLabelText("Question"), {
      target: { value: "Which queue should we use?" },
    });
    await user.click(sheet.getByRole("button", { name: "Add context" }));
    fireEvent.change(sheet.getByLabelText("Context notes"), { target: { value: "src/queue.ts" } });
    await user.selectOptions(sheet.getByLabelText("Project"), "ledgerline");
    await user.click(sheet.getByRole("button", { name: "Debate" }));
    await user.click(sheet.getByRole("button", { name: "Start council" }));

    expect(room.pending("councils.start").params).toEqual({
      question: "Which queue should we use?",
      context: "src/queue.ts",
      projectId: "ledgerline",
      groupId: "balanced",
      format: "debate",
    });
    await room.respond("councils.start", { ...councilFixture("wal-live"), id: "fresh" });
    await waitFor(() => expect(location.pathname).toBe("/council/fresh"));
    expect(onClose).toHaveBeenCalled();
  });

  it("tells the owner when the council could not start and keeps the sheet", async () => {
    const { user, room, sheet, onClose } = await openSheet();
    fireEvent.change(sheet.getByLabelText("Question"), { target: { value: "Which queue?" } });
    await user.click(sheet.getByRole("button", { name: "Start council" }));
    await room.fail("councils.start", "validation", "Council requires at least 2 voice models");
    expect(await screen.findByText("Council requires at least 2 voice models")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(
      (sheet.getByRole("button", { name: "Start council" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("closes on Cancel, on Escape and on a click on the scrim", async () => {
    const { user, sheet, onClose } = await openSheet();
    await user.click(sheet.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);

    const dialog = screen.getByRole("dialog", { name: "New council" });
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 560, 400));
    const clickAt = (clientX: number, clientY: number) =>
      dialog.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, clientY }));
    clickAt(200, 200);
    expect(onClose).toHaveBeenCalledTimes(2);
    clickAt(10, 10);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
