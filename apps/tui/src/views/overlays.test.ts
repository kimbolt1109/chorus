import { describe, expect, it } from "vitest";

import { createAppState, type AppState, type Modal } from "@/app/state.js";
import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTextInput, insertText } from "@/ui/textInput.js";
import { createTheme } from "@/ui/theme.js";
import { floatOverlay, maxModalOffset, renderModal } from "./overlays.js";

const theme = createTheme({ noColor: false, env: {} });
const options = { width: 84, height: 24, theme, now: 0 };

function draw(modal: Modal, size: Partial<typeof options> = {}): string[] {
  const state: AppState = { ...createAppState({ serverUrl: "" }), modal };
  return renderModal(state, { ...options, ...size }) ?? [];
}

const palette = (index: number, query = ""): Modal => ({
  kind: "palette",
  query: insertText(createTextInput(), query),
  index,
});

describe("dialogs", () => {
  it("draws every row at the dialog's own width", () => {
    const modals: Modal[] = [
      palette(4),
      { kind: "models", query: createTextInput(), index: 0 },
      { kind: "help", offset: 0 },
      { kind: "switcher", index: 2 },
      { kind: "notice", title: "Pair a phone", rows: ["code 123", "x".repeat(200)] },
    ];
    for (const modal of modals) {
      for (const width of [34, 60, 84]) {
        const widths = draw(modal, { width }).map((row) => visibleWidth(row));
        expect(new Set(widths)).toEqual(new Set([width]));
      }
    }
  });

  it("marks the selected row even without colour, and only that row", () => {
    const rows = draw(palette(3)).map(stripAnsi);
    // The search field carries the same mark, above the list.
    const marked = rows.filter((row) => /^ {3}› \S/.test(row));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("Councils");
  });

  it("keeps the selected row in view all the way down a long list", () => {
    for (let index = 0; index < 16; index++) {
      const rows = draw(palette(index), { height: 14 }).map(stripAnsi);
      expect(rows.length).toBeLessThanOrEqual(14);
      expect(rows.some((row) => /^ {3}› \S/.test(row))).toBe(true);
    }
  });

  it("stops help at its last row", () => {
    const limit = maxModalOffset({ kind: "help", offset: 0 }, options);
    expect(limit).toBeGreaterThan(0);
    expect(draw({ kind: "help", offset: 9_999 })).toEqual(draw({ kind: "help", offset: limit }));
  });

  it("scrolls a notice that is taller than the screen, and says that there is more", () => {
    const rows = ["first", "long ".repeat(60).trim(), "last"];
    const notice = (offset?: number): Modal => ({
      kind: "notice",
      title: "Pair a device",
      rows,
      ...(offset === undefined ? {} : { offset }),
    });
    const size = { width: 40, height: 12 };
    const top = draw(notice(), size).map(stripAnsi);
    expect(top).toHaveLength(12);
    expect(top.join("\n")).toContain("first");
    expect(top.join("\n")).toMatch(/esc close +↓ \d+ more/);

    const limit = maxModalOffset(notice(), size);
    const end = draw(notice(limit), size).map(stripAnsi);
    expect(end).toHaveLength(12);
    expect(end.join("\n")).toContain("last");
    expect(end.join("\n")).toContain("esc close");
    expect(end.join("\n")).not.toContain("more");
    expect(draw(notice(9_999), size).map(stripAnsi)).toEqual(end);
  });

  it("keeps a notice that fits as short as its text", () => {
    const rows = draw({ kind: "notice", title: "Pair a device", rows: ["code 123"] }).map(
      stripAnsi,
    );
    expect(rows).toHaveLength(7);
    expect(rows.join("\n")).not.toContain("scroll");
  });

  it("colours each file of a diff under its own heading", () => {
    const rows = draw({
      kind: "diff",
      title: "Changes",
      scope: "thread",
      offset: 0,
      loading: false,
      rows: ["modify src/a.ts  +1 -1", "@@ -4,1 +4,1 @@", "-old", "+new"],
    }).map(stripAnsi);
    expect(rows.join("\n")).toMatch(/± src\/a\.ts modify +\+1 −1/);
    expect(rows.join("\n")).toMatch(/4 -old[^]*4 \+new/);
  });

  it("floats over the screen and leaves the rest readable at the same width", () => {
    const behind = Array.from({ length: 10 }, () => "conversation ".repeat(4).slice(0, 50));
    const rows = floatOverlay(["dialog row"], behind, 50, theme);
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(visibleWidth(row)).toBe(50);
    expect(stripAnsi(rows.join("\n"))).toContain("dialog row");
    expect(stripAnsi(rows[0] ?? "")).toContain("conversation");
  });
});
