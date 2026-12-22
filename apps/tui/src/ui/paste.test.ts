import { describe, expect, it } from "vitest";

import {
  applyPaste,
  expandPastes,
  foldPaste,
  imagePlaceholder,
  lineCount,
  looksLikeImagePath,
  normalizePasted,
  pastePlaceholder,
  shouldFoldPaste,
} from "./paste.js";
import { createTextInput } from "./textInput.js";

describe("paste folding", () => {
  it("normalises CRLF and CR line endings", () => {
    expect(normalizePasted("a\r\nb\rc")).toBe("a\nb\nc");
    expect(lineCount("a\nb\nc")).toBe(3);
    expect(lineCount("")).toBe(0);
  });

  it("folds pastes longer than three lines or 800 characters", () => {
    expect(shouldFoldPaste("one\ntwo\nthree")).toBe(false);
    expect(shouldFoldPaste("one\ntwo\nthree\nfour")).toBe(true);
    expect(shouldFoldPaste("x".repeat(800))).toBe(false);
    expect(shouldFoldPaste("x".repeat(801))).toBe(true);
  });

  it("labels multi-line pastes with a line count and single-line pastes with a char count", () => {
    expect(pastePlaceholder(1, "a\nb\nc\nd\ne")).toBe("[Pasted text #1 +5 lines]");
    expect(pastePlaceholder(2, "x".repeat(1234))).toBe("[Pasted text #2 +1,234 chars]");
  });

  it("numbers entries after the highest existing paste", () => {
    const first = foldPaste("a\nb\nc\nd", []);
    const second = foldPaste("e\nf\ng\nh", [first.entry]);
    expect(first.entry.id).toBe(1);
    expect(second.entry.id).toBe(2);
    expect(second.placeholder).toBe("[Pasted text #2 +4 lines]");
  });

  it("inserts short pastes directly and long pastes as placeholders", () => {
    const short = applyPaste(createTextInput("look: "), "hello", []);
    expect(short.input.text).toBe("look: hello");
    expect(short.entries).toHaveLength(0);

    const long = applyPaste(createTextInput("summarize "), "a\nb\nc\nd", []);
    expect(long.input.text).toBe("summarize [Pasted text #1 +4 lines] ");
    expect(long.entries).toHaveLength(1);
  });

  it("expands placeholders that survive in the draft and leaves deleted ones out", () => {
    const first = foldPaste("line\n".repeat(5), []);
    const second = foldPaste("other\n".repeat(4), [first.entry]);
    expect(expandPastes(`see ${first.placeholder}`, [first.entry, second.entry])).toBe(
      `see ${first.entry.text}`,
    );
    expect(expandPastes("plain text", [first.entry])).toBe("plain text");
  });
});

describe("pasted image paths", () => {
  it("recognises local image paths and rejects prose or URLs", () => {
    expect(looksLikeImagePath("C:\\Users\\me\\shot.png")).toBe(true);
    expect(looksLikeImagePath("/tmp/shot.jpeg")).toBe(true);
    expect(looksLikeImagePath('"/tmp/my shot.png"')).toBe(true);
    expect(looksLikeImagePath("/tmp/my shot.png")).toBe(false);
    expect(looksLikeImagePath("/tmp/my shot.png", () => true)).toBe(true);
    expect(looksLikeImagePath("shot.webp")).toBe(true);
    expect(looksLikeImagePath("https://example.com/a.png")).toBe(false);
    expect(looksLikeImagePath("look at this shot.png please")).toBe(false);
    expect(looksLikeImagePath("two\npaths.png")).toBe(false);
    expect(looksLikeImagePath("notes.md")).toBe(false);
  });

  it("builds positional image placeholders", () => {
    expect(imagePlaceholder(1)).toBe("[Image #1]");
    expect(imagePlaceholder(3)).toBe("[Image #3]");
  });
});
