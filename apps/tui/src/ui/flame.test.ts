import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "./ansi.js";
import { renderFlame, renderWordmark, WORDMARK_WIDTH } from "./flame.js";
import { createTheme } from "./theme.js";

const theme = createTheme({ noColor: false, env: {} });

describe("flame", () => {
  it("fills exactly the cells it was given, at every size the app uses", () => {
    for (const rows of [6, 8, 11]) {
      const flame = renderFlame({ theme, width: rows * 4, rows, time: 1.3 });
      expect(flame).toHaveLength(rows);
      for (const row of flame) expect(visibleWidth(row)).toBe(rows * 4);
    }
  });

  it("draws the same picture for the same moment and moves between moments", () => {
    const at = (time: number): string =>
      renderFlame({ theme, width: 40, rows: 11, time }).join("\n");
    expect(at(2)).toBe(at(2));
    expect(at(2)).not.toBe(at(2.6));
  });

  it("still draws a shape without colour or Unicode", () => {
    const ascii = createTheme({ noColor: true, ascii: true, env: {} });
    const text = renderFlame({ theme: ascii, width: 40, rows: 11, time: 0 }).join("");
    expect(text.trim()).not.toBe("");
    expect(text).toMatch(/^[\x20-\x7e]+$/);
  });

  it("draws the wordmark as one straight block", () => {
    const widths = renderWordmark(theme).map((row) => visibleWidth(row));
    expect(new Set(widths)).toEqual(new Set([WORDMARK_WIDTH]));
    expect(stripAnsi(renderWordmark(theme).join("")).trim()).not.toBe("");
  });
});
