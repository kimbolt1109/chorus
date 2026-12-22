import { describe, expect, it } from "vitest";

import { LINE_ERASE, moveCursor, SCREEN_CLEAR, stripAnsi, visibleWidth } from "./ansi.js";
import {
  createFrame,
  diffFrames,
  dropCells,
  fitHeight,
  fitRow,
  foldToAscii,
  paintOnPage,
  plainRows,
  renderFrame,
} from "./frame.js";
import { createTheme, detectColor, detectUnicode, spinnerGlyph } from "./theme.js";

describe("frame", () => {
  it("fits every row to the screen width, padding short rows and clipping long ones", () => {
    const frame = createFrame(["ab", "abcdef"], 4);
    expect(plainRows(frame)).toEqual(["ab  ", "abcd"]);
    expect(frame.rows.every((row) => visibleWidth(row) === 4)).toBe(true);
    expect(fitRow("abcdef", 3)).toBe("abc");
  });

  it("keeps ANSI colour while fitting so a styled row is not flattened", () => {
    const row = fitRow("\x1b[31mred\x1b[39m", 5);
    expect(visibleWidth(row)).toBe(5);
    expect(stripAnsi(row)).toBe("red  ");
  });

  it("pads and clips height so stale lines are always overwritten", () => {
    const frame = createFrame(["one", "two", "three"], 6);
    expect(plainRows(fitHeight(frame, 2))).toEqual(["one   ", "two   "]);
    expect(plainRows(fitHeight(frame, 4))).toEqual(["one   ", "two   ", "three ", "      "]);
  });

  it("writes only the rows that changed, and clears rows that disappeared", () => {
    const before = createFrame(["a", "b", "c"], 3);
    const after = createFrame(["a", "B", "c"], 3);
    const write = diffFrames(before, after);
    expect(write).toBe(`${moveCursor(2, 1)}B`);

    const shrunk = diffFrames(createFrame(["a", "b", "c"], 3), createFrame(["a"], 3));
    expect(shrunk).toContain(`${moveCursor(2, 1)}${LINE_ERASE}`);
    expect(shrunk).toContain(`${moveCursor(3, 1)}${LINE_ERASE}`);
  });

  it("repaints everything after a resize, because every row moved", () => {
    const write = diffFrames(createFrame(["a"], 4), createFrame(["a"], 5));
    expect(write.startsWith(SCREEN_CLEAR)).toBe(true);
  });

  it("writes nothing when the frame did not change", () => {
    const frame = createFrame(["stable"], 10);
    expect(diffFrames(frame, createFrame(["stable"], 10))).toBe("");
  });

  it("renders a full frame with one cursor move per row", () => {
    const write = renderFrame(createFrame(["one", "two"], 5), { clear: true });
    expect(write).toBe(`${SCREEN_CLEAR}${moveCursor(1, 1)}one  ${moveCursor(2, 1)}two  `);
  });
});

describe("page", () => {
  it("folds drawing characters to ASCII one for one", () => {
    expect(foldToAscii("╔═ a › b ═╗")).toBe("+- a > b -+");
  });

  it("drops cells from the left of plain text, splitting no wide character", () => {
    expect(dropCells("abcdef", 2)).toBe("cdef");
    expect(dropCells("漢字x", 1)).toBe(" 字x");
    expect(dropCells("ab", 9)).toBe("");
  });

  it("returns to the page's colours, never to the terminal's", () => {
    const row = paintOnPage("a\u001b[48;2;1;2;3mb\u001b[49mc", "#ffffff", "#000000");
    const body = row.slice(0, row.lastIndexOf("c"));
    expect(stripAnsi(row)).toBe("abc");
    expect(body).not.toContain("\u001b[49m");
  });
});

describe("theme", () => {
  it("turns colour off for NO_COLOR and a dumb terminal", () => {
    expect(detectColor({})).toBe(true);
    expect(detectColor({ NO_COLOR: "1" })).toBe(false);
    expect(detectColor({ TERM: "dumb" })).toBe(false);
  });

  it("falls back to ASCII glyphs when asked or when the terminal is dumb", () => {
    expect(detectUnicode({})).toBe(true);
    expect(detectUnicode({ APP_TUI_ASCII: "1" })).toBe(false);
    expect(detectUnicode({ TERM: "dumb" })).toBe(false);
    expect(createTheme({ env: { TERM: "dumb" } }).glyphs.prompt).toBe(">");
  });

  it("cycles the spinner and survives a negative frame counter", () => {
    const theme = createTheme({ noColor: true });
    expect(spinnerGlyph(theme, 0)).toBe(theme.glyphs.spinner[0]);
    expect(spinnerGlyph(theme, -1)).toBe(theme.glyphs.spinner[theme.glyphs.spinner.length - 1]);
  });
});
