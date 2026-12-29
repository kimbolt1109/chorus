import type { Run, TurnItem } from "@chorus/core";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunBlock } from "@/features/thread/RunBlock";

import { buttonNamed, factProposal, mountFacts } from "./facts.fixtures";
import { RememberProvider } from "./RememberProvider";

afterEach(cleanup);

const RUN: Run = {
  id: "run-1",
  threadId: "t1",
  ordinal: 1,
  status: "completed",
  input: { text: "The dev port is 4173.", attachments: [] },
  fromOwner: true,
  model: { model: "opus-5.5" },
  mode: "ask",
  checkpointRef: null,
  failure: null,
  tokens: null,
  queuedAt: "2026-12-06T10:00:00.000Z",
  startedAt: "2026-12-06T10:00:01.000Z",
  endedAt: "2026-12-06T10:00:30.000Z",
};

const said = (id: string, text: string, more: Partial<TurnItem> = {}): TurnItem =>
  ({ id, type: "user_message", status: "completed", text, attachments: [], ...more }) as TurnItem;

function mount(
  options: {
    run?: Partial<Run>;
    items?: TurnItem[];
    projectId?: string | null;
    may?: boolean;
  } = {},
) {
  const { run = {}, items = [], projectId = "project-1", may = true } = options;
  const rig = mountFacts(
    <RememberProvider projectId={projectId}>
      <RunBlock
        group={{
          run: { ...RUN, ...run },
          items: items.map((item) => ({ runId: RUN.id, item })),
          requests: [],
        }}
        threadId="t1"
        providers={undefined}
        fallbackProvider={undefined}
        busy={false}
        onRevert={vi.fn()}
        onStop={vi.fn()}
      />
    </RememberProvider>,
  );
  const ready = () => rig.answer("devices.access", { result: { filesystemWrite: may } });
  return { ...rig, ready };
}

const offers = () => screen.queryAllByRole("button", { name: "Remember this" });

describe("the offer to remember a message", () => {
  it("shows the exact line first and writes it only after the owner confirms", async () => {
    const { user, answer, sent, ready } = mount();
    expect(offers()).toHaveLength(0);
    await ready();
    await user.click(offers()[0]!);

    const dialog = screen.getByRole("dialog", { name: "Remember this" });
    expect(within(dialog).getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "The dev port is 4173.",
    );
    const line = factProposal("The dev port is 4173.");
    expect(await answer("projectFacts.propose", { result: line })).toEqual({
      projectId: "project-1",
      change: { type: "add", text: "The dev port is 4173." },
    });
    expect(within(dialog).getByText("- The dev port is 4173. (2026-12-27)")).toBeTruthy();
    expect(within(dialog).getByText(/CLAUDE\.md, line 8/)).toBeTruthy();
    expect(sent("projectFacts.apply")).toBe(0);

    await user.click(buttonNamed("Add to CLAUDE.md"));
    expect(
      await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } }),
    ).toEqual({
      projectId: "project-1",
      change: { type: "add", text: "The dev port is 4173." },
      revision: line.revision,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Added to CLAUDE.md")).toBeTruthy();
  });

  it("cannot be confirmed until the edited words have been shown", async () => {
    const { user, answer, ready } = mount();
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", { result: factProposal("The dev port is 4173.") });
    expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(false);

    await user.type(screen.getByRole("textbox"), " Always.");
    expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(true);
    await answer("projectFacts.propose", { error: "This would weaken a test." });
    expect(screen.getByRole("alert").textContent).toContain("This would weaken a test.");
    expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(true);
  });

  it("shows the change again, and holds the button a moment, when the file changed", async () => {
    const { user, answer, ready } = mount();
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", { result: factProposal("The dev port is 4173.") });
    await user.click(buttonNamed("Add to CLAUDE.md"));
    const newer = factProposal("The dev port is 4173.", { firstLine: 40, revision: "newer" });
    await answer("projectFacts.apply", { result: { status: "changed", proposal: newer } });

    expect(screen.getByText(/nothing was written/)).toBeTruthy();
    expect(screen.getByText(/CLAUDE\.md, line 41/)).toBeTruthy();
    expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(true);
    await waitFor(() => expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(false), {
      timeout: 3_000,
    });
    await user.click(buttonNamed("Add to CLAUDE.md"));
    expect(
      await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } }),
    ).toMatchObject({ revision: "newer" });
  });

  it("can be confirmed again after a write that failed, with a change worked out anew", async () => {
    const { user, answer, sent, ready } = mount();
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", { result: factProposal("The dev port is 4173.") });
    await user.click(buttonNamed("Add to CLAUDE.md"));
    await answer("projectFacts.apply", { error: "CLAUDE.md may be open in another program." });
    expect(screen.getByRole("alert").textContent).toContain("open in another program");
    expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(true);

    await answer("projectFacts.propose", {
      result: factProposal("The dev port is 4173.", { revision: "fresh" }),
    });
    expect(screen.getByRole("alert").textContent).toContain("open in another program");
    await waitFor(() => expect(buttonNamed("Add to CLAUDE.md").disabled).toBe(false), {
      timeout: 3_000,
    });
    const asked = sent("projectFacts.propose");
    await user.click(buttonNamed("Add to CLAUDE.md"));
    expect(screen.queryByRole("alert")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(sent("projectFacts.propose")).toBe(asked);
    expect(
      await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } }),
    ).toMatchObject({ revision: "fresh" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks again when the connection is back, and says if the lost write went through", async () => {
    const { user, answer, ready, drop, reconnect } = mount();
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", { result: factProposal("The dev port is 4173.") });
    await user.click(buttonNamed("Add to CLAUDE.md"));
    drop();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/connection/i));
    await reconnect();
    await answer("projectFacts.propose", { error: "CLAUDE.md already says this." });
    expect(screen.getByRole("alert").textContent).toBe("CLAUDE.md already says this.");
  });

  it("does not close the next dialog when an earlier write is answered late", async () => {
    const { user, answer, ready } = mount({
      items: [said("steered", "Not 5173, use 4173", { fromOwner: true } as Partial<TurnItem>)],
    });
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", { result: factProposal("The dev port is 4173.") });
    await user.click(buttonNamed("Add to CLAUDE.md"));
    await user.click(screen.getByRole("button", { name: /^Cancel/ }));
    await user.click(offers()[1]!);
    await answer("projectFacts.apply", { result: { status: "written", file: "CLAUDE.md" } });
    expect(screen.getByText("Added to CLAUDE.md")).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Not 5173, use 4173");
  });

  it("says so when confirming makes a new file, and what the file needs", async () => {
    const { user, answer, ready } = mount();
    await ready();
    await user.click(offers()[0]!);
    const note = "Claude Code reads it when CLAUDE.md has a line with @AGENTS.md.";
    await answer("projectFacts.propose", {
      result: factProposal("The dev port is 4173.", { file: "AGENTS.md", fileExists: false, note }),
    });
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.queryByText(/every agent/i)).toBeNull();
    expect(buttonNamed("Make AGENTS.md").disabled).toBe(false);
  });

  it("is made only for words of the owner, also when sent into a running turn", async () => {
    const { ready } = mount({
      run: { fromOwner: undefined, input: { text: "Prompt of a schedule", attachments: [] } },
      items: [
        said("echo", "Text a CLI repeats"),
        said("steered", "Not 5173, use 4173", { fromOwner: true } as Partial<TurnItem>),
        said("quoted", "> const port = 1;", { fromOwner: true } as Partial<TurnItem>),
      ],
    });
    await ready();
    expect(offers()).toHaveLength(1);
    expect(offers()[0]!.closest("section")?.textContent).toContain("Not 5173, use 4173");
  });

  it("is gone after the owner has taken write access from the device meanwhile", async () => {
    const { user, answer, ready } = mount();
    await ready();
    await user.click(offers()[0]!);
    await answer("projectFacts.propose", {
      error: "This paired device does not have filesystem:write permission",
    });
    await answer("devices.access", { result: { filesystemWrite: false } });
    expect(screen.getByRole("alert").textContent).toContain("does not have filesystem:write");
    await user.click(screen.getByRole("button", { name: /^Cancel/ }));
    expect(offers()).toHaveLength(0);
  });

  it("is not made on a device that may only read, nor outside a project", async () => {
    const { ready } = mount({ may: false });
    await ready();
    expect(offers()).toHaveLength(0);
    cleanup();
    const { sent } = mount({ projectId: null });
    expect(offers()).toHaveLength(0);
    expect(sent("devices.access")).toBe(0);
  });
});
