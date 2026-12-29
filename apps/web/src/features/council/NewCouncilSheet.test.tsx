import type { CouncilSeat, ModelRef, ShellSnapshot } from "@chorus/core";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";

import { councilFixture, mountCouncil } from "./council.fixtures";
import { NewCouncilSheet } from "./NewCouncilSheet";

// These tests drive a dialog through several steps; a busy machine must not time them out.
vi.setConfig({ testTimeout: 20_000 });

const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };
const AGY = { profileId: "agy", model: "gemini-4-neon-high" };

function seat(role: CouncilSeat["role"], model: ModelRef, label: string = role): CouncilSeat {
  return {
    seatId: `seat-${label}`,
    label,
    role,
    model,
    lens: null,
    threadId: null,
    status: "done",
    absentReason: null,
  };
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

async function openSheet(onClose = vi.fn(), shell?: ShellSnapshot) {
  const user = userEvent.setup();
  const room = await mountCouncil(<NewCouncilSheet onClose={onClose} />);
  await room.feedShell(shell);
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

  it("starts from the last council's seats", async () => {
    const { room, sheet } = await openSheet();
    expect(room.requests("councils.list")[0]?.params).toEqual({ limit: 1 });
    await room.respond("councils.list", {
      councils: [
        {
          ...councilFixture("wal"),
          createdAt: "2026-12-12T09:00:00Z",
          seats: [seat("voice", CODEX, "A"), seat("voice", AGY, "B"), seat("chair", CODEX)],
        },
      ],
    });

    expect(sheet.getByRole("button", { name: /^Voice 1 gpt-6\.2-sol/ })).toBeTruthy();
    expect(sheet.getByRole("button", { name: /^Voice 2 gemini-4-neon-high/ })).toBeTruthy();
    expect(sheet.queryByRole("button", { name: /^Voice 3/ })).toBeNull();
    expect(sheet.getByRole("button", { name: /^Chair gpt-6\.2-sol/ })).toBeTruthy();
  });

  it("starts from the ready tools before any council, and asks for a verifier only for Fugu", async () => {
    const { user, sheet } = await openSheet();
    expect(sheet.getByRole("button", { name: /^Voice 1 opus-5\.5/ })).toBeTruthy();
    expect(sheet.getByRole("button", { name: /^Voice 3 gemini-4-neon-high/ })).toBeTruthy();
    expect(sheet.getByRole("button", { name: /^Chair opus-5\.5/ })).toBeTruthy();
    expect(sheet.queryByRole("button", { name: /^Verifier/ })).toBeNull();

    await user.click(sheet.getByRole("button", { name: "Fugu" }));
    expect(sheet.getByRole("button", { name: /^Verifier gpt-6\.2-sol/ })).toBeTruthy();
  });

  it("will not start with fewer than two voices, and says why", async () => {
    const { user, sheet } = await openSheet();
    fireEvent.change(sheet.getByLabelText("Question"), { target: { value: "Which queue?" } });
    await user.click(sheet.getByRole("button", { name: "Remove voice 1" }));
    await user.click(sheet.getByRole("button", { name: "Remove voice 1" }));

    expect(sheet.getByText("Add at least two voices.")).toBeTruthy();
    expect(
      (sheet.getByRole("button", { name: "Start council" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("seats an OpenCode model as a voice, picked from the full model list", async () => {
    const { user, room, sheet } = await openSheet(
      vi.fn(),
      withDemoOpenCode(createDemoData().shell),
    );
    fireEvent.change(sheet.getByLabelText("Question"), { target: { value: "Which queue?" } });
    await user.click(sheet.getByRole("button", { name: "Add voice" }));
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "muse");
    await user.keyboard("{Enter}");
    await user.click(sheet.getByRole("button", { name: "Start council" }));

    const params = room.pending("councils.start").params as { voices: { model: unknown }[] };
    expect(params.voices.at(-1)).toEqual({
      model: { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" },
    });
  });

  it("shows the turns each tool will spend, with its current limit", async () => {
    const { user, sheet } = await openSheet();
    await user.click(sheet.getByRole("button", { name: "Fugu" }));
    const field = within(
      sheet.getByText("What this will use").closest(".council-field") as HTMLElement,
    );
    expect(field.getByText("Claude · 4 turns")).toBeTruthy();
    expect(field.getByText("62%")).toBeTruthy();
    expect(field.getByText("Codex · 3 turns")).toBeTruthy();
    expect(field.getByText("Antigravity · 2 turns")).toBeTruthy();
    expect(field.getByText("84%").className).toContain("council-limit__pct");
    expect(field.getByText("One pass. If verification fails, Fugu runs one more.")).toBeTruthy();
  });

  it("starts the council with the question, format, seats and project, then opens the room", async () => {
    const { user, room, sheet, onClose } = await openSheet();
    fireEvent.change(sheet.getByLabelText("Question"), {
      target: { value: "Which queue should we use?" },
    });
    await user.click(sheet.getByRole("button", { name: "Add context" }));
    fireEvent.change(sheet.getByLabelText("Context notes"), { target: { value: "src/queue.ts" } });
    await user.selectOptions(sheet.getByLabelText("Project"), "ledgerline");
    await user.click(sheet.getByRole("button", { name: "Debate" }));
    await user.click(sheet.getByRole("button", { name: "Start council" }));

    const claude = { profileId: "claude", model: "opus-5.5", effort: "high" };
    expect(room.pending("councils.start").params).toEqual({
      question: "Which queue should we use?",
      context: "src/queue.ts",
      projectId: "ledgerline",
      format: "debate",
      voices: [
        { model: claude },
        { model: { profileId: "codex", model: "gpt-6.2-sol", effort: "high" } },
        { model: AGY },
      ],
      chair: claude,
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
