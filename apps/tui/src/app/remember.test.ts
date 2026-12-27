import type { ProjectFactProposal, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createTextInput, setText } from "@/ui/textInput.js";
import { createRemember } from "./remember.js";
import { fakeHost } from "./screens/testHost.js";
import type { AppState } from "./state.js";

const LINE = "- The dev port is 4173. (2026-12-27)";
const SHOWN: ProjectFactProposal = {
  file: "CLAUDE.md",
  fileExists: true,
  firstLine: 7,
  lines: [
    { kind: "same", text: "- Use pnpm." },
    { kind: "added", text: LINE },
    { kind: "same", text: "" },
  ],
  note: null,
  revision: "revision-1",
};
const COMMAND = "/remember The dev port is 4173.";
const WORDS = "The dev port is 4173.";

function setup(
  answers: { propose?: () => unknown; apply?: () => unknown } = {},
  state: Partial<AppState> = {},
) {
  const clock = { now: 10_000 };
  const fake = fakeHost({
    answers: {
      "projectFacts.propose": answers.propose ?? (() => SHOWN),
      "projectFacts.apply": answers.apply ?? (() => ({ status: "written", file: "CLAUDE.md" })),
    },
    state: {
      draft: setText(createTextInput(), COMMAND),
      launchProjectId: "launched",
      thread: { thread: { projectId: "p1" } as Thread } as AppState["thread"],
      ...state,
    },
  });
  const remember = createRemember(fake.host, () => clock.now);
  const modal = () => {
    const open = fake.state().modal;
    return open?.kind === "confirm" ? open : null;
  };
  /** What Enter in the dialog does: it closes, then its command runs. */
  const confirm = async (after = 1_000) => {
    clock.now += after;
    fake.patch({ modal: null });
    await remember.write();
  };
  const sent = (method: string) => fake.calls.filter((call) => call.method === method);
  return { ...fake, remember, modal, confirm, sent, clock };
}

describe("/remember", () => {
  it("shows the exact line and its place, and writes nothing yet", async () => {
    const app = setup();
    await app.remember.propose(WORDS);
    expect(app.sent("projectFacts.propose")[0]?.params).toEqual({
      projectId: "p1",
      change: { type: "add", text: WORDS },
    });
    expect(app.modal()).toMatchObject({ title: "Add this to CLAUDE.md?", command: "rememberDo" });
    expect(app.modal()?.body.split("\n")[0]).toBe(LINE);
    expect(app.modal()?.body).toContain("Line 8, below: - Use pnpm.");
    expect(app.sent("projectFacts.apply")).toEqual([]);
    expect(app.state().draft.text).toBe(COMMAND);
  });

  it("writes what was shown after the confirmation, and then clears the command", async () => {
    const app = setup();
    await app.remember.propose(WORDS);
    await app.confirm();
    expect(app.sent("projectFacts.apply")[0]?.params).toEqual({
      projectId: "p1",
      change: { type: "add", text: WORDS },
      revision: "revision-1",
    });
    expect(app.toasts).toEqual([
      { kind: "success", text: "Added to CLAUDE.md. New agent sessions read it." },
    ]);
    expect(app.state().draft.text).toBe("");
    await app.confirm();
    expect(app.sent("projectFacts.apply")).toHaveLength(1);
  });

  it("does not take an Enter that was pressed as the dialog appeared", async () => {
    const app = setup();
    await app.remember.propose(WORDS);
    await app.confirm(100);
    expect(app.sent("projectFacts.apply")).toEqual([]);
    expect(app.modal()?.body).toContain(LINE);
    await app.confirm();
    expect(app.sent("projectFacts.apply")).toHaveLength(1);
  });

  it("shows the change again when the file changed meanwhile", async () => {
    let tries = 0;
    const newer = { ...SHOWN, firstLine: 40, revision: "revision-2" };
    const app = setup({
      apply: () => {
        tries += 1;
        return tries === 1
          ? { status: "changed", proposal: newer }
          : { status: "written", file: "CLAUDE.md" };
      },
    });
    await app.remember.propose(WORDS);
    await app.confirm();
    expect(app.modal()?.body).toContain("Line 41");
    expect(app.modal()?.body).toContain("The file changed after you looked");
    expect(app.state().draft.text).toBe(COMMAND);
    await app.confirm();
    expect(app.sent("projectFacts.apply")[1]?.params).toMatchObject({ revision: "revision-2" });
  });

  it("names a new file and a new heading, and what the file needs", async () => {
    const note = "Claude Code reads it when CLAUDE.md has a line with @AGENTS.md.";
    const app = setup({
      propose: () => ({
        ...SHOWN,
        file: "AGENTS.md",
        fileExists: false,
        firstLine: 1,
        lines: ["## Project facts", "", LINE].map((text) => ({ kind: "added", text })),
        note,
      }),
    });
    await app.remember.propose(WORDS);
    expect(app.modal()).toMatchObject({ title: "Make AGENTS.md with this?", label: "Make" });
    expect(app.modal()?.body.split("\n").slice(0, 2)).toEqual(["## Project facts", LINE]);
    expect(app.modal()?.body).toContain(note);
    expect(app.modal()?.body).not.toMatch(/every agent/i);
  });

  it("keeps the words when the server refuses them", async () => {
    const app = setup({
      propose: () => {
        throw new Error("CLAUDE.md already says this.");
      },
    });
    await app.remember.propose(WORDS);
    expect(app.toasts).toEqual([{ kind: "danger", text: "CLAUDE.md already says this." }]);
    expect(app.state().modal).toBeNull();
    expect(app.state().draft.text).toBe(COMMAND);
  });

  it("uses the words of a folded paste", async () => {
    const placeholder = "[Pasted text #1 +900 chars]";
    const app = setup(
      {},
      { pastes: [{ id: 1, placeholder, text: WORDS, lines: 1, chars: WORDS.length }] },
    );
    await app.remember.propose(placeholder);
    expect(app.sent("projectFacts.propose")[0]?.params).toMatchObject({ change: { text: WORDS } });
  });

  it("takes the project the terminal was started in when no thread is open", async () => {
    const app = setup({}, { thread: null });
    await app.remember.propose(WORDS);
    expect(app.sent("projectFacts.propose")[0]?.params).toMatchObject({ projectId: "launched" });
  });

  it("asks for nothing without words or without a project", async () => {
    const empty = setup();
    await empty.remember.propose("");
    expect(empty.toasts[0]?.text).toBe("Usage: /remember <text>");
    const scratch = setup(
      {},
      { thread: { thread: { projectId: null } as Thread } as AppState["thread"] },
    );
    await scratch.remember.propose(WORDS);
    expect(scratch.toasts[0]?.text).toMatch(/belongs to no project/);
    expect([...empty.calls, ...scratch.calls]).toEqual([]);
  });

  it("does not open over something else, nor clear a draft that has changed", async () => {
    const app = setup({
      propose: () => {
        app.patch({ modal: { kind: "help", offset: 0 } });
        return SHOWN;
      },
    });
    await app.remember.propose(WORDS);
    expect(app.state().modal?.kind).toBe("help");
    await app.confirm();
    expect(app.sent("projectFacts.apply")).toEqual([]);

    const other = setup();
    await other.remember.propose(WORDS);
    other.patch({ draft: setText(createTextInput(), "Something else") });
    await other.confirm();
    expect(other.state().draft.text).toBe("Something else");
  });
});
