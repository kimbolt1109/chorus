import { describe, expect, it } from "vitest";

import { createAppState } from "@/app/state.js";
import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import { renderSidebar } from "./sidebar.js";

describe("sidebar", () => {
  it("fills its column exactly at any height", () => {
    const theme = createTheme({ noColor: false, env: {} });
    for (const height of [1, 3, 9, 40]) {
      const rows = renderSidebar(createAppState({ serverUrl: "" }), {
        width: 42,
        height,
        theme,
        time: 0,
      });
      expect(rows).toHaveLength(height);
      for (const row of rows) expect(visibleWidth(row)).toBe(42);
    }
  });

  it("says how to hide itself", () => {
    const theme = createTheme({ noColor: true, env: {} });
    const rows = renderSidebar(createAppState({ serverUrl: "" }), {
      width: 42,
      height: 20,
      theme,
      time: 0,
    });
    expect(stripAnsi(rows.join("\n"))).toContain("ctrl+b hides this");
  });
});
