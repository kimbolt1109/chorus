import { describe, expect, it } from "vitest";

import { stripAnsi } from "./ansi.js";
import { highlightCode } from "./codeHighlight.js";
import { createTheme } from "./theme.js";

const { styler, palette } = createTheme({ noColor: false, env: {} });

describe("highlightCode", () => {
  it("colours code without changing a character of it", () => {
    for (const [language, line] of [
      ["ts", 'const a = `x${1}`; // "note"'],
      ["py", "def f(x): return 'a' # b"],
      ["json", '{"a": [1, true, null]}'],
      ["", "plain words 123"],
    ] as const) {
      expect(stripAnsi(highlightCode(line, language, styler, palette))).toBe(line);
    }
    expect(highlightCode("const a = 1;", "ts", styler, palette)).toContain("\u001b[");
  });
});
