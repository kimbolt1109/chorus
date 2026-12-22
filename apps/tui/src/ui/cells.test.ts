import { describe, expect, it } from "vitest";

import { moveCursor } from "./ansi.js";
import { diffRow } from "./cells.js";
import { renderFlame } from "./flame.js";
import { createFrame, diffFrames, renderFrame } from "./frame.js";
import { createTheme } from "./theme.js";

const red = (text: string): string => `\u001b[38;2;255;0;0m${text}\u001b[39m`;

describe("diffRow", () => {
  it("writes only the cells that changed", () => {
    expect(diffRow("abcdefghij", "abcdefghiX", 3)).toBe(`${moveCursor(3, 10)}X`);
    expect(diffRow("abcdefghij", "Xbcdefghij", 3)).toBe(`${moveCursor(3, 1)}X`);
  });

  it("sees a change of colour alone, and leaves no colour behind", () => {
    expect(diffRow("abc", `a${red("b")}c`, 1)).toBe(
      `${moveCursor(1, 2)}\u001b[0;38;2;255;0;0mb\u001b[0m`,
    );
  });

  it("finds nothing to write when only the escapes differ, not the picture", () => {
    expect(diffRow(red("ab"), red("a") + red("b"), 1)).toBe("");
  });

  it("counts a wide character as two columns", () => {
    expect(diffRow("漢字ab", "漢字aX", 1)).toBe(`${moveCursor(1, 6)}X`);
    expect(diffRow("漢a", "xya", 1)).toBe(`${moveCursor(1, 1)}xy`);
  });

  it("gives up on a row it cannot read, so the whole row is sent", () => {
    expect(diffRow("abc", "\u001b[2Kabc", 1)).toBeNull();
    expect(diffRow("abc", "abcd", 1)).toBeNull();
  });

  it("sends far less for the next frame of the flame than for the whole of it", () => {
    const theme = createTheme({ noColor: false, env: {} });
    const at = (time: number) => createFrame(renderFlame({ theme, width: 44, rows: 11, time }), 44);
    const whole = renderFrame(at(1.12)).length;
    expect(diffFrames(at(1), at(1.12)).length).toBeLessThan(whole / 2);
  });
});
