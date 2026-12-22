import { describe, expect, it } from "vitest";

import { createTheme, detectMotion, voiceColor } from "./theme.js";

describe("theme", () => {
  it("moves unless it is asked to stay still", () => {
    expect(detectMotion({})).toBe(true);
    for (const value of ["0", "off", "false", " No "]) {
      expect(detectMotion({ APP_TUI_MOTION: value })).toBe(false);
    }
    expect(createTheme({ env: { APP_TUI_MOTION: "0" } }).motion).toBe(false);
  });

  it("gives each tool its own colour, whether named by kind or by label", () => {
    expect(voiceColor("claude work account")).toBe(voiceColor("Claude Code"));
    const voices = ["claude", "codex", "opencode"].map((name) => voiceColor(name));
    expect(new Set(voices).size).toBe(3);
  });
});
