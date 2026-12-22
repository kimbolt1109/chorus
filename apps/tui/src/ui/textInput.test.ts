import { describe, expect, it } from "vitest";

import {
  backspace,
  clearDraft,
  createTextInput,
  cursorPosition,
  deleteForward,
  deleteWordBefore,
  historyNext,
  historyPrevious,
  insertNewline,
  insertText,
  isBlank,
  killToLineEnd,
  killToLineStart,
  moveDown,
  moveLeft,
  moveLineEnd,
  moveLineStart,
  moveRight,
  moveUp,
  moveWordLeft,
  setText,
  submitDraft,
  wrapInput,
  wrapWithIndex,
} from "./textInput.js";

describe("text input", () => {
  it("inserts at the caret and moves it", () => {
    let input = createTextInput();
    input = insertText(input, "hello");
    expect(input.text).toBe("hello");
    expect(input.cursor).toBe(5);
    input = moveLeft(moveLeft(input));
    input = insertText(input, "XX");
    expect(input.text).toBe("helXXlo");
    expect(input.cursor).toBe(5);
  });

  it("normalises pasted CRLF into newlines", () => {
    const input = insertText(createTextInput(), "one\r\ntwo\rthree");
    expect(input.text).toBe("one\ntwo\nthree");
  });

  it("deletes one character, one emoji, and forward", () => {
    expect(backspace(createTextInput("abc")).text).toBe("ab");
    expect(backspace(createTextInput("a\u{1F600}")).text).toBe("a");
    const middle = { ...createTextInput("abc"), cursor: 1 };
    expect(deleteForward(middle).text).toBe("ac");
  });

  it("moves by word, line and document edges", () => {
    const input = createTextInput("alpha beta gamma");
    expect(moveWordLeft(input).cursor).toBe(11);
    expect(moveLineStart(input).cursor).toBe(0);
    expect(moveLineEnd({ ...input, cursor: 0 }).cursor).toBe(16);
    expect(moveRight({ ...input, cursor: 16 }).cursor).toBe(16);
  });

  it("kills to the line start and end", () => {
    const input = { ...createTextInput("first\nsecond"), cursor: 9 };
    expect(killToLineStart(input).text).toBe("first\nond");
    expect(killToLineEnd(input).text).toBe("first\nsec");
  });

  it("deletes the word before the caret", () => {
    expect(deleteWordBefore(createTextInput("one two three")).text).toBe("one two ");
  });

  it("wraps to the window, preferring the last space and tracking the source offset", () => {
    expect(wrapInput(createTextInput("alpha beta gamma"), 10)).toEqual(["alpha beta", "gamma"]);
    const segments = wrapWithIndex("alpha beta gamma", 10);
    expect(segments).toEqual([
      { start: 0, end: 10 },
      { start: 11, end: 16 },
    ]);
  });

  it("hard-splits a word longer than the window and never loops", () => {
    expect(wrapInput(createTextInput("abcdefghij"), 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapInput(createTextInput("\u{1F600}"), 1)).toEqual(["\u{1F600}"]);
  });

  it("keeps empty lines from explicit newlines", () => {
    expect(wrapInput(createTextInput("a\n\nb"), 20)).toEqual(["a", "", "b"]);
  });

  it("puts the caret on the visual row the renderer draws", () => {
    const input = { ...createTextInput("alpha beta gamma"), cursor: 12 };
    expect(cursorPosition(input, 10)).toEqual({ row: 1, column: 1, rowCount: 2 });
    expect(cursorPosition(createTextInput(""), 10)).toEqual({ row: 0, column: 0, rowCount: 1 });
  });

  it("browses history only from a single line, and restores the draft afterwards", () => {
    let input = createTextInput("", ["first", "second"]);
    input = moveUp(input);
    expect(input.text).toBe("second");
    input = moveUp(input);
    expect(input.text).toBe("first");
    input = moveDown(input);
    expect(input.text).toBe("second");
    input = moveDown(input);
    expect(input.text).toBe("");
    expect(input.historyIndex).toBeNull();
  });

  it("uses up and down for logical lines once the draft is multi-line", () => {
    const input = { ...createTextInput("one\ntwo"), cursor: 2 };
    expect(moveUp(input).cursor).toBe(2);
    expect(moveDown(input).cursor).toBe(6);
    expect(insertNewline(createTextInput("a")).text).toBe("a\n");
  });

  it("submits into history, skipping an immediate repeat, and clears the draft", () => {
    const first = submitDraft(createTextInput("hello"));
    expect(first.sent).toBe("hello");
    expect(first.input.text).toBe("");
    const second = submitDraft(setText(first.input, "hello"));
    expect(second.input.history).toEqual(["hello"]);
  });

  it("reports blank, clears, and ignores history moves with no history", () => {
    expect(isBlank(createTextInput("   "))).toBe(true);
    expect(clearDraft(createTextInput("x")).text).toBe("");
    expect(historyPrevious(createTextInput("x")).text).toBe("x");
    expect(historyNext(createTextInput("x")).text).toBe("x");
  });
});
