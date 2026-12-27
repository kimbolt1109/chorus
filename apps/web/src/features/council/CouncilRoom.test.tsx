import type { Council } from "@chorus/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { NewTeamRunOpenerContext } from "@/features/shell/creation/useNewTeamRunOpener";
import { closeFileDraft, useFileDraft } from "@/features/panel/fileDraftBus";

import { cancelledFixture, councilFixture, mountCouncil, useQuietTimers } from "./council.fixtures";
import { CouncilRoom } from "./CouncilRoom";
import { decisionGoalText } from "./councilActions";
import { COUNCIL_POLL_MS } from "./councilView";

// These tests drive a whole room against a scripted socket; a busy machine must not time them out.
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
});

afterEach(() => {
  cleanup();
  closeFileDraft();
  vi.useRealTimers();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("reading a running council", () => {
  it("reads it again every 1.5 seconds while it works", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal-live" />);
    expect(room.requests("councils.get")).toHaveLength(1);
    expect(room.requests("councils.get")[0]?.params).toEqual({ councilId: "wal-live" });

    await room.respond("councils.get", { council: councilFixture("wal-live") });
    expect(screen.getByText("The chair decides after verification")).toBeTruthy();

    await tick(COUNCIL_POLL_MS - 1);
    expect(room.requests("councils.get")).toHaveLength(1);
    await tick(1);
    expect(room.requests("councils.get")).toHaveLength(2);

    await room.respond("councils.get", { council: councilFixture("wal-live") });
    await tick(COUNCIL_POLL_MS);
    expect(room.requests("councils.get")).toHaveLength(3);
  });

  it("stops reading the moment the council settles", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal-live" />);
    await room.respond("councils.get", { council: councilFixture("wal-live") });
    await tick(COUNCIL_POLL_MS);
    expect(room.requests("councils.get")).toHaveLength(2);

    await room.respond("councils.get", { council: councilFixture("wal") });
    expect(screen.getByRole("heading", { name: "Chair's decision" })).toBeTruthy();
    await tick(COUNCIL_POLL_MS * 10);
    expect(room.requests("councils.get")).toHaveLength(2);
  });

  it("stops reading when the room goes away", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal-live" />);
    await room.respond("councils.get", { council: councilFixture("wal-live") });
    cleanup();
    await tick(COUNCIL_POLL_MS * 10);
    expect(room.requests("councils.get")).toHaveLength(1);
  });

  it("does not read a council that is already decided more than once", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });
    await tick(COUNCIL_POLL_MS * 10);
    expect(room.requests("councils.get")).toHaveLength(1);
  });

  it("says when the council does not exist and stops asking", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="nope" />);
    await room.fail("councils.get", "not_found", "Council nope not found");
    expect(screen.getByText("Council not found")).toBeTruthy();
    await tick(COUNCIL_POLL_MS * 10);
    expect(room.requests("councils.get")).toHaveLength(1);
  });
});

describe("the room while it works", () => {
  it("shows the stages, the live seats and the cross-check so far", async () => {
    const room = await mountCouncil(<CouncilRoom councilId="wal-live" />);
    await room.respond("councils.get", { council: councilFixture("wal-live") });
    await room.feedShell();

    const stages = within(screen.getByRole("list", { name: "Progress" }));
    expect(stages.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Answers",
      "Cross-check",
      "Verification",
      "Decision",
    ]);
    expect(
      stages.getByText("Verification").closest("[aria-current]")?.getAttribute("aria-current"),
    ).toBe("step");

    const seats = within(screen.getByRole("region", { name: "Seats" }));
    expect(seats.getByText("Voice A")).toBeTruthy();
    expect(seats.getByText("Checking")).toBeTruthy();
    expect(seats.getByText("Waiting")).toBeTruthy();
    expect(seats.getAllByText(/^Done · /)).toHaveLength(3);

    expect(screen.getByText("Checking answer B")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Chair's decision" })).toBeNull();
    expect(screen.queryByPlaceholderText(/follow-up/)).toBeNull();
  });

  it("cancels the council and keeps what was answered", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal-live" />);
    await room.respond("councils.get", { council: councilFixture("wal-live") });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(room.pending("councils.cancel").params).toEqual({ councilId: "wal-live" });
    await room.respond("councils.cancel", cancelledFixture());

    expect(screen.getByText("The council was cancelled")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("heading", { name: /^Answers/ })).toBeTruthy();
    await tick(COUNCIL_POLL_MS * 5);
    expect(room.requests("councils.get")).toHaveLength(1);
  });
});

describe("the decision", () => {
  it("shows the recommendation, the verdict, the dissent, open questions and next steps", async () => {
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });
    await room.feedShell();

    expect(
      screen.getByRole("heading", { name: "Should the event store move to WAL mode?" }),
    ).toBeTruthy();
    const decision = within(screen.getByRole("region", { name: "Chair's decision" }));
    expect(decision.getByText(/^Yes\. Move the event store to WAL/)).toBeTruthy();
    expect(decision.getByText("Majority, 2 of 3")).toBeTruthy();
    expect(decision.getByText("Medium confidence")).toBeTruthy();
    expect(decision.getByText("Verified, 91 of 100")).toBeTruthy();
    expect(decision.getByText("Dissent from C")).toBeTruthy();
    expect(decision.getByText(/WAL makes copying the file for backup unsafe/)).toBeTruthy();
    expect(decision.getByText("Which step takes the nightly backup today?")).toBeTruthy();
    expect(decision.getByText("VACUUM INTO").tagName).toBe("CODE");

    expect(screen.getByText("Chair Claude Opus 5.5")).toBeTruthy();
    expect(screen.getByText("Group Balanced")).toBeTruthy();
    expect(screen.getByText("ledgerline")).toBeTruthy();

    const answers = within(screen.getByRole("region", { name: /^Answers/ }));
    expect(answers.getByText("Ranked first by 1, second by 1")).toBeTruthy();
    expect(answers.getByText("Won verification")).toBeTruthy();
    expect(answers.getByText("Revised after cross-check")).toBeTruthy();
    expect(screen.getByText("A ranked B first, then C")).toBeTruthy();
    expect(screen.getByText("Answer B passed with 91 of 100")).toBeTruthy();
  });

  it("asks the same voices a follow-up and reads the council again", async () => {
    useQuietTimers();
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });

    const send = screen.getByRole("button", { name: "Send" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Follow-up question" }), {
      target: { value: "What if the disk is a network drive?" },
    });
    fireEvent.click(send);

    expect(room.pending("councils.followUp").params).toEqual({
      councilId: "wal",
      question: "What if the disk is a network drive?",
    });
    await room.respond("councils.followUp", {
      ...councilFixture("wal-live"),
      id: "wal",
      status: "answering",
      round: 2,
    });
    expect(screen.getByText("The voices are answering alone")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Follow-up question" })).toBeNull();

    await tick(COUNCIL_POLL_MS);
    expect(room.requests("councils.get")).toHaveLength(2);
  });

  describe("after a follow-up that did not finish", () => {
    /** The decision of the first question is still stored; the second question got no answer. */
    const unfinished = (status: Council["status"]): Council => ({
      ...councilFixture("wal"),
      status,
      question: "What if the disk is a network drive?",
      round: 2,
      error: status === "failed" ? "Usage limit reached" : null,
    });

    it.each(["failed", "cancelled"] as const)("can be asked again when it %s", async (status) => {
      const user = userEvent.setup();
      const room = await mountCouncil(<CouncilRoom councilId="wal" />);
      await room.respond("councils.get", { council: unfinished(status) });

      const box = screen.getByRole("textbox", { name: "Follow-up question" });
      expect(box.getAttribute("placeholder")).toMatch(/last decision/);
      await user.type(box, "And on a network drive?");
      await user.click(screen.getByRole("button", { name: "Send" }));
      expect(room.pending("councils.followUp").params).toEqual({
        councilId: "wal",
        question: "And on a network drive?",
      });
      await room.respond("councils.followUp", unfinished("answering"));
      expect(screen.queryByRole("textbox", { name: "Follow-up question" })).toBeNull();
    });

    it("keeps the question typed and says why when the server refuses it", async () => {
      const user = userEvent.setup();
      const room = await mountCouncil(<CouncilRoom councilId="wal" />);
      await room.respond("councils.get", { council: unfinished("failed") });

      const box = screen.getByRole("textbox", { name: "Follow-up question" });
      await user.type(box, "And on a network drive?");
      await user.click(screen.getByRole("button", { name: "Send" }));
      await room.fail("councils.followUp", "conflict", "Cannot follow up on this council");

      expect(await screen.findByText("Cannot follow up on this council")).toBeTruthy();
      expect((box as HTMLTextAreaElement).value).toBe("And on a network drive?");
      expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });

    it("offers no follow-up when no question was ever decided", async () => {
      const room = await mountCouncil(<CouncilRoom councilId="wal" />);
      await room.respond("councils.get", {
        council: { ...unfinished("failed"), decision: null, round: 1 },
      });
      expect(screen.getByText("The council stopped")).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: "Follow-up question" })).toBeNull();
    });
  });

  it("starts a thread whose first message is the decision, then opens it", async () => {
    const user = userEvent.setup();
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });
    await room.feedShell();

    await user.click(screen.getByRole("button", { name: "Start a thread from this" }));
    const create = room.pending("threads.create");
    expect(create.params).toEqual({
      projectId: "ledgerline",
      profileId: "claude",
      model: { model: "claude-opus-5.5" },
      mode: "ask",
      title: "Should the event store move to WAL mode?",
      worktree: null,
    });
    const example = createDemoData().shell.threads[0];
    if (example === undefined) throw new Error("No demo thread");
    await room.respond("threads.create", {
      ...example,
      id: "from-council",
      projectId: "ledgerline",
      profileId: "claude",
      status: "idle",
      worktree: null,
    });

    const send = room.pending("threads.send");
    expect(send.params).toMatchObject({
      threadId: "from-council",
      attachments: [],
      delivery: "queue",
      // The models' words, not the owner's: never offered as something to remember.
      composed: true,
    });
    const text = (send.params as { text: string }).text;
    expect(text).toContain("Decision: Yes. Move the event store to WAL");
    expect(text).toContain("Dissent:\n- C: WAL makes copying the file for backup unsafe");
    await room.respond("threads.send", { runId: "run-1" });
    await waitFor(() => expect(location.pathname).toBe("/t/from-council"));
  });

  it("tells the owner when there is no tool to start the thread in", async () => {
    const user = userEvent.setup();
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });

    await user.click(screen.getByRole("button", { name: "Start a thread from this" }));
    expect(await screen.findByText("No tool is available. Turn one on in Settings.")).toBeTruthy();
    expect(room.requests("threads.create")).toHaveLength(0);
  });
});

describe("New council from the room", () => {
  it("opens the sheet in the council's project", async () => {
    const user = userEvent.setup();
    const room = await mountCouncil(<CouncilRoom councilId="wal" />);
    await room.respond("councils.get", { council: councilFixture("wal") });
    await room.feedShell();

    await user.click(screen.getByRole("button", { name: "New council" }));
    const sheet = screen.getByRole("dialog", { name: "New council" });
    expect((within(sheet).getByLabelText("Project") as HTMLSelectElement).value).toBe("ledgerline");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

function Harness({ onOpenPanel }: { onOpenPanel(): void }) {
  const [inRoom, setInRoom] = useState(true);
  return (
    <>
      {inRoom && <CouncilRoom councilId="wal" onOpenPanel={onOpenPanel} />}
      <button onClick={() => setInRoom(false)}>Leave room</button>
      <DraftProbe />
    </>
  );
}

function DraftProbe() {
  const draft = useFileDraft();
  return (
    <output aria-label="Draft">
      {draft === null ? "none" : `${draft.projectId}|${draft.path}`}
    </output>
  );
}

describe("acting on the decision", () => {
  async function decidedRoom(council: Council = councilFixture("wal"), onOpenPanel = vi.fn()) {
    const openNewTeamRun = vi.fn();
    const room = await mountCouncil(
      <NewTeamRunOpenerContext value={openNewTeamRun}>
        <Harness onOpenPanel={onOpenPanel} />
      </NewTeamRunOpenerContext>,
    );
    await room.respond("councils.get", { council });
    return { room, user: userEvent.setup(), onOpenPanel, openNewTeamRun };
  }

  it("opens the New team run window in the council's project with the decision as the goal", async () => {
    const { room, user, openNewTeamRun } = await decidedRoom();
    await user.click(screen.getByRole("button", { name: "Start a team run" }));

    expect(openNewTeamRun).toHaveBeenCalledWith({
      projectId: "ledgerline",
      goal: decisionGoalText(councilFixture("wal")),
    });
    expect(room.requests("teams.create")).toHaveLength(0);
  });

  it("disables both actions with the reason for a council that has no project", async () => {
    const { room, user } = await decidedRoom({ ...councilFixture("wal"), projectId: null });
    const reason = "A team run and an ADR need a project. This council has none.";
    for (const name of ["Start a team run", "Save as ADR"]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(reason);
    }
    expect(screen.getByText(reason)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save as ADR" }));
    expect(room.requests("files.search")).toHaveLength(0);
  });

  it("drafts the next ADR from the project's folder, opens it in the panel and writes nothing", async () => {
    const { room, user, onOpenPanel } = await decidedRoom();
    await user.click(screen.getByRole("button", { name: "Save as ADR" }));

    const searches = room.requests("files.search").map((request) => request.params);
    expect(searches).toEqual([
      { projectId: "ledgerline", query: "docs/adr", limit: 200 },
      { projectId: "ledgerline", query: "docs/decisions", limit: 200 },
    ]);
    // The harness answers the newest request first: docs/decisions, then docs/adr.
    await room.respond("files.search", [
      { path: "docs/decisions", kind: "dir" },
      { path: "docs/decisions/008-wal.md", kind: "file" },
      { path: "docs/decisions/009-event-store.md", kind: "file" },
    ]);
    await room.respond("files.search", []);
    await waitFor(() =>
      expect(screen.getByLabelText("Draft").textContent).toBe(
        "ledgerline|docs/decisions/010-should-the-event-store-move-to-wal-mode.md",
      ),
    );
    expect(onOpenPanel).toHaveBeenCalledWith("files");
    expect(room.requests("files.write")).toHaveLength(0);
  });

  it("falls back to docs/adr, starting at 001, when the project has no ADR folder", async () => {
    const { room, user } = await decidedRoom();
    await user.click(screen.getByRole("button", { name: "Save as ADR" }));
    await room.respond("files.search", []);
    await room.respond("files.search", []);
    await waitFor(() =>
      expect(screen.getByLabelText("Draft").textContent).toBe(
        "ledgerline|docs/adr/001-should-the-event-store-move-to-wal-mode.md",
      ),
    );
  });

  it("tells the owner when the project's files cannot be read", async () => {
    const { room, user } = await decidedRoom();
    await user.click(screen.getByRole("button", { name: "Save as ADR" }));
    await room.fail("files.search", "not_found", "Project not found.");
    await room.respond("files.search", []);
    expect(await screen.findByText("Project not found.")).toBeTruthy();
    expect(screen.getByLabelText("Draft").textContent).toBe("none");
  });

  it("withdraws the draft when the room goes away", async () => {
    const { room, user } = await decidedRoom();
    await user.click(screen.getByRole("button", { name: "Save as ADR" }));
    await room.respond("files.search", []);
    await room.respond("files.search", []);
    await waitFor(() => expect(screen.getByLabelText("Draft").textContent).not.toBe("none"));
    await user.click(screen.getByRole("button", { name: "Leave room" }));
    expect(screen.getByLabelText("Draft").textContent).toBe("none");
  });
});
