import { describe, expect, it } from "vitest";

import { createAnsiStyler, stripAnsi, visibleWidth } from "./ansi.js";
import { band, fadingRule, keyHints, splitRow } from "./rows.js";

const styler = createAnsiStyler(false);

describe("rows", () => {
  it("pins the right side and lets the left side give way", () => {
    expect(splitRow("name", "ok", 10)).toBe("name    ok");
    expect(splitRow("a very long name", "ok", 10)).toBe("a very… ok");
  });

  it("returns to the band after a nested background, not to the page", () => {
    const row = band(styler, "#102030", styler.bgHex("#ffffff", "x"), 6);
    expect(visibleWidth(row)).toBe(6);
    expect(row.split("\u001b[49m")).toHaveLength(2);
    expect(row.endsWith("\u001b[49m")).toBe(true);
  });

  it("draws rules and key hints at their plain width", () => {
    expect(stripAnsi(fadingRule(styler, "─", 5, "#ffffff", "#000000"))).toBe("─────");
    expect(stripAnsi(keyHints(styler, "#ffffff", [{ key: "esc", label: "close" }]))).toBe(
      "esc close",
    );
  });
});
