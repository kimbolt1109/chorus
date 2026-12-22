import { describe, expect, it } from "vitest";

import {
  cleanText,
  clearScreen,
  createAnsiStyler,
  drawBox,
  enterAltScreen,
  fg256,
  fgHex,
  hexToRgb,
  leaveAltScreen,
  moveCursor,
  renderMeterBar,
  stripAnsi,
  truncateText,
  visibleWidth,
  wrapText,
} from "./ansi.js";

describe("ansi helpers", () => {
  it("parses 3-char and 6-char hex colors cleanly", () => {
    expect(hexToRgb("#2358A6")).toEqual({ r: 35, g: 88, b: 166 });
    expect(hexToRgb("#abc")).toEqual({ r: 170, g: 187, b: 204 });
    expect(hexToRgb("invalid")).toBeNull();
  });

  it("emits truecolor and 256-color sequences when color is enabled and omits when NO_COLOR", () => {
    expect(fgHex("#6093E8", "Uriel", false)).toBe("\x1b[38;2;96;147;232mUriel\x1b[39m");
    expect(fgHex("#6093E8", "Uriel", true)).toBe("Uriel");
    expect(fg256(214, "warn", false)).toBe("\x1b[38;5;214mwarn\x1b[39m");
    expect(fg256(214, "warn", true)).toBe("warn");

    const styler = createAnsiStyler(true);
    expect(styler.bold("Title")).toBe("Title");
    expect(styler.dim("Muted")).toBe("Muted");
  });

  it("provides clean cursor and screen control escapes", () => {
    expect(clearScreen()).toBe("\x1b[2J\x1b[H");
    expect(moveCursor(3, 5)).toBe("\x1b[3;5H");
    expect(enterAltScreen()).toContain("\x1b[?1049h");
    expect(leaveAltScreen()).toContain("\x1b[?1049l");
  });

  it("measures visible width ignoring ANSI codes and truncates/wraps safely", () => {
    const colored = fgHex("#F08A63", "Claude Code", false);
    expect(stripAnsi(colored)).toBe("Claude Code");
    expect(visibleWidth(colored)).toBe(11);
    expect(stripAnsi(truncateText(colored, 6))).toBe("Claud…");
    expect(wrapText("alpha beta gamma delta", 10)).toEqual(["alpha beta", "gamma", "delta"]);
  });

  it("draws aligned Unicode boxes and meter bars", () => {
    const box = drawBox(["line 1", "line 2"], { title: "Today", width: 20, noColor: true });
    const rows = box.split("\n");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^╭─ Today ─+╮$/);
    expect(rows[3]).toMatch(/^╰─+╯$/);
    for (const row of rows) {
      expect(visibleWidth(row)).toBe(20);
    }

    expect(renderMeterBar(50, 10, true)).toBe("[█████░░░░░] 50%");
  });

  it("removes escapes and control characters that would repaint the screen", () => {
    expect(cleanText("\u001b[31mred\u001b[0m\tx\u001b]0;title\u0007\u0008!")).toBe("red  x!");
  });

  it("keeps the colour reset that follows a cut", () => {
    const cut = truncateText("\u001b[31mlong red text\u001b[39m", 5);
    expect(cut.endsWith("\u001b[39m")).toBe(true);
    expect(visibleWidth(cut)).toBe(5);
  });
});
