import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { nextFocus, resolveKey, type KeyContext, type KeyStroke } from "./keymap.js";

function context(overrides: Partial<KeyContext> = {}): KeyContext {
  return {
    modal: null,
    dockKind: null,
    focus: "composer",
    screen: false,
    busy: false,
    draftEmpty: false,
    ...overrides,
  };
}

/** The key press Node reports when the terminal sends these bytes. */
function pressOf(bytes: string): Promise<KeyStroke> {
  const input = new PassThrough();
  emitKeypressEvents(input);
  const press = new Promise<KeyStroke>((resolve) => {
    input.once("keypress", (_text: string | undefined, key: KeyStroke) => resolve(key));
  });
  input.write(bytes);
  return press;
}

describe("the Esc key as a terminal sends it", () => {
  it("does what the screen says it does", async () => {
    const escape = await pressOf("\x1b");
    const command = (overrides: Partial<KeyContext>) => resolveKey(escape, context(overrides));

    expect(command({ dockKind: "approval" })).toEqual({ kind: "dock", action: "decline" });
    expect(command({ dockKind: "question" })).toEqual({ kind: "dock", action: "skip" });
    expect(command({ screen: true })).toEqual({ kind: "closeScreen" });
    expect(command({ focus: "transcript" })).toEqual({ kind: "focus", delta: 1 });
    expect(command({ busy: true })).toEqual({ kind: "interrupt" });
    expect(command({})).toEqual({ kind: "edit", op: "clear" });
    expect(command({ modal: { kind: "help", offset: 0 } })).toEqual({
      kind: "modal",
      action: "cancel",
    });
  });

  it("denies a waiting approval, and does not stop the turn, while a message is being written", async () => {
    const writing = context({ dockKind: "approval", typing: true, busy: true });
    expect(resolveKey(await pressOf("\x1b"), writing)).toEqual({
      kind: "dock",
      action: "decline",
    });
  });

  it("is not a letter pressed with Alt", async () => {
    const dock = context({ dockKind: "approval" });
    expect(resolveKey(await pressOf("\x1by"), dock)).toEqual({ kind: "ignore" });
  });
});

describe("keymap", () => {
  it("opens help on ? when the composer is empty, but types it into a draft", () => {
    expect(resolveKey({ name: "?", sequence: "?" }, context({ draftEmpty: true }))).toEqual({
      kind: "toggleHelp",
    });
    expect(resolveKey({ name: "?", sequence: "?" }, context())).toEqual({
      kind: "insert",
      text: "?",
    });
    expect(resolveKey({ name: "?", sequence: "?" }, context({ focus: "transcript" }))).toEqual({
      kind: "toggleHelp",
    });
  });

  it("quits on Ctrl+C and Ctrl+Q before anything else", () => {
    expect(
      resolveKey({ name: "c", ctrl: true }, context({ modal: { kind: "help", offset: 0 } })),
    ).toEqual({
      kind: "quit",
    });
  });

  it("opens the palette and the model picker on their chords", () => {
    expect(resolveKey({ name: "k", ctrl: true }, context())).toEqual({ kind: "palette" });
    expect(resolveKey({ name: "p", ctrl: true }, context())).toEqual({ kind: "models" });
    expect(resolveKey({ name: "b", ctrl: true }, context())).toEqual({ kind: "toggleSidebar" });
    expect(resolveKey({ name: "n", ctrl: true }, context())).toEqual({ kind: "newThread" });
    expect(resolveKey({ name: "o", ctrl: true }, context())).toEqual({ kind: "sessions" });
  });

  it("pastes the clipboard on Ctrl+V and Alt+V", () => {
    expect(resolveKey({ name: "v", ctrl: true }, context())).toEqual({ kind: "pasteClipboard" });
    expect(resolveKey({ name: "v", meta: true }, context())).toEqual({ kind: "pasteClipboard" });
  });

  it("sends with Enter and steers with Ctrl+Enter", () => {
    expect(resolveKey({ name: "return" }, context())).toEqual({ kind: "send", delivery: "queue" });
    expect(resolveKey({ name: "return", ctrl: true }, context())).toEqual({
      kind: "send",
      delivery: "steer",
    });
  });

  it("stops a running turn with Esc, and otherwise clears the draft", () => {
    expect(resolveKey({ name: "escape" }, context({ busy: true }))).toEqual({ kind: "interrupt" });
    expect(resolveKey({ name: "escape" }, context())).toEqual({ kind: "edit", op: "clear" });
  });

  it("moves focus with Tab and shifts it back with Shift+Tab", () => {
    expect(resolveKey({ name: "tab" }, context())).toEqual({ kind: "focus", delta: 1 });
    expect(resolveKey({ name: "tab", shift: true }, context())).toEqual({
      kind: "focus",
      delta: -1,
    });
  });

  it("inserts printable text and maps editing keys", () => {
    expect(resolveKey({ name: "a", sequence: "a" }, context())).toEqual({
      kind: "insert",
      text: "a",
    });
    expect(resolveKey({ name: "?", sequence: "?" }, context())).toEqual({
      kind: "insert",
      text: "?",
    });
    expect(resolveKey({ name: "backspace" }, context())).toEqual({ kind: "edit", op: "backspace" });
    expect(resolveKey({ name: "up" }, context())).toEqual({ kind: "edit", op: "up" });
    expect(resolveKey({ name: "w", ctrl: true }, context())).toEqual({
      kind: "edit",
      op: "wordDelete",
    });
    expect(resolveKey({ name: "j", ctrl: true }, context())).toEqual({
      kind: "edit",
      op: "newline",
    });
  });

  it("answers an approval with y, a and n wherever focus sits", () => {
    const dock = context({ dockKind: "approval", focus: "transcript" });
    expect(resolveKey({ name: "y" }, dock)).toEqual({ kind: "dock", action: "allow_once" });
    expect(resolveKey({ name: "a" }, dock)).toEqual({ kind: "dock", action: "allow_always" });
    expect(resolveKey({ name: "n" }, dock)).toEqual({ kind: "dock", action: "reject_once" });
    expect(resolveKey({ name: "n", shift: true }, dock)).toEqual({
      kind: "dock",
      action: "reject_always",
    });
    expect(resolveKey({ name: "escape" }, dock)).toEqual({ kind: "dock", action: "decline" });
  });

  it("does not treat a question's typed letters as decisions", () => {
    const dock = context({ dockKind: "question" });
    expect(resolveKey({ name: "a", sequence: "a" }, dock)).toEqual({ kind: "insert", text: "a" });
    expect(resolveKey({ name: "3", sequence: "3" }, dock)).toEqual({
      kind: "dock",
      action: { kind: "digit", value: 3 },
    });
    expect(resolveKey({ name: "return" }, dock)).toEqual({ kind: "dock", action: "submit" });
    expect(resolveKey({ name: "escape" }, dock)).toEqual({ kind: "dock", action: "skip" });
  });

  it("moves in the sidebar and opens the selected thread", () => {
    const sidebar = context({ focus: "sidebar" });
    expect(resolveKey({ name: "j" }, sidebar)).toEqual({ kind: "move", delta: 1 });
    expect(resolveKey({ name: "k" }, sidebar)).toEqual({ kind: "move", delta: -1 });
    expect(resolveKey({ name: "return" }, sidebar)).toEqual({ kind: "open" });
  });

  it("scrolls the transcript and folds reasoning", () => {
    const transcript = context({ focus: "transcript" });
    expect(resolveKey({ name: "j" }, transcript)).toEqual({ kind: "scroll", delta: -1 });
    expect(resolveKey({ name: "k" }, transcript)).toEqual({ kind: "scroll", delta: 1 });
    expect(resolveKey({ name: "z" }, transcript)).toEqual({ kind: "expand" });
  });

  it("routes modal keys to the modal handler and keeps text for its query", () => {
    const palette = context({ modal: { kind: "palette", query: {} as never, index: 0 } });
    expect(resolveKey({ name: "escape" }, palette)).toEqual({ kind: "modal", action: "cancel" });
    expect(resolveKey({ name: "return" }, palette)).toEqual({ kind: "modal", action: "accept" });
    expect(resolveKey({ name: "down" }, palette)).toEqual({ kind: "modal", action: "next" });
    expect(resolveKey({ name: "x", sequence: "x" }, palette)).toEqual({
      kind: "insert",
      text: "x",
    });
  });

  it("cycles focus only between the conversation and the prompt", () => {
    expect(nextFocus("transcript", 1)).toBe("composer");
    expect(nextFocus("composer", 1)).toBe("transcript");
    expect(nextFocus("composer", -1)).toBe("transcript");
    // A stale sidebar focus lands on the prompt.
    expect(nextFocus("sidebar", 1)).toBe("composer");
  });

  it("types letters into a message while an approval waits, instead of deciding", () => {
    const writing = context({ dockKind: "approval", typing: true });
    for (const letter of ["a", "y", "n"]) {
      expect(resolveKey({ name: letter, sequence: letter }, writing)).toEqual({
        kind: "insert",
        text: letter,
      });
    }
  });

  it("types digits into a free-text answer once it has words", () => {
    const writing = context({ dockKind: "question", typing: true });
    expect(resolveKey({ name: "3", sequence: "3" }, writing)).toEqual({
      kind: "insert",
      text: "3",
    });
    expect(resolveKey({ name: "return" }, writing)).toEqual({ kind: "dock", action: "submit" });
  });

  it("chooses with a digit after words where a question takes only its choices", () => {
    const writing = { dockKind: "question", typing: true, takesOnlyChoices: true } as const;
    expect(resolveKey({ name: "3", sequence: "3" }, context(writing))).toEqual({
      kind: "dock",
      action: { kind: "digit", value: 3 },
    });
    const message = context({ ...writing, isDraftMessage: true });
    expect(resolveKey({ name: "3", sequence: "3" }, message)).toEqual({
      kind: "insert",
      text: "3",
    });
  });

  it("sends a message that was there before the question, or puts it aside with Tab", () => {
    const writing = context({ dockKind: "question", typing: true, isDraftMessage: true });
    expect(resolveKey({ name: "return" }, writing)).toEqual({ kind: "send", delivery: "queue" });
    expect(resolveKey({ name: "tab" }, writing)).toEqual({ kind: "dock", action: "aside" });
  });

  it("goes between the parts of a question with Tab, and to the conversation when there is one", () => {
    const parts = (questionParts: number) => context({ dockKind: "question", questionParts });
    expect(resolveKey({ name: "tab" }, parts(2))).toEqual({ kind: "dock", action: "next" });
    expect(resolveKey({ name: "tab", shift: true }, parts(2))).toEqual({
      kind: "dock",
      action: "prev",
    });
    expect(resolveKey({ name: "tab" }, parts(1))).toEqual({ kind: "focus", delta: 1 });
  });

  it("chooses an approval option with the arrows and confirms with Enter", () => {
    const dock = context({ dockKind: "approval", draftEmpty: true });
    expect(resolveKey({ name: "right" }, dock)).toEqual({ kind: "dock", action: "next" });
    expect(resolveKey({ name: "left" }, dock)).toEqual({ kind: "dock", action: "prev" });
    expect(resolveKey({ name: "return" }, dock)).toEqual({ kind: "dock", action: "submit" });
  });

  it("lets a dialog's search field take every letter, spaces and deletes", () => {
    const palette = context({ modal: { kind: "palette", query: {} as never, index: 0 } });
    for (const text of ["j", "k", " "]) {
      expect(resolveKey({ name: text === " " ? "space" : text, sequence: text }, palette)).toEqual({
        kind: "insert",
        text,
      });
    }
    expect(resolveKey({ name: "backspace" }, palette)).toEqual({ kind: "edit", op: "backspace" });
    expect(resolveKey({ name: "w", ctrl: true }, palette)).toEqual({
      kind: "edit",
      op: "wordDelete",
    });
  });

  it("keeps j and k as movement in a dialog without a text field", () => {
    const switcher = context({ modal: { kind: "switcher", index: 0 } });
    expect(resolveKey({ name: "j", sequence: "j" }, switcher)).toEqual({
      kind: "modal",
      action: "next",
    });
  });

  it("tells Shift+G and Shift+Z apart from g and z in the transcript", () => {
    const transcript = context({ focus: "transcript" });
    expect(resolveKey({ name: "g", shift: true }, transcript)).toEqual({ kind: "scrollBottom" });
    expect(resolveKey({ name: "g" }, transcript)).toEqual({ kind: "scroll", delta: 100000 });
    expect(resolveKey({ name: "z", shift: true }, transcript)).toEqual({ kind: "expandAll" });
  });

  it("scrolls the conversation from the prompt with PgUp and PgDn", () => {
    expect(resolveKey({ name: "pageup" }, context())).toEqual({ kind: "scroll", delta: 10 });
    expect(resolveKey({ name: "pagedown" }, context())).toEqual({ kind: "scroll", delta: -10 });
  });
});
