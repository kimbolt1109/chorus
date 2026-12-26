import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import {
  detailHeight,
  renderPanel,
  panelRows,
  detailLines,
  type PanelOptions,
  type PanelSection,
} from "./panel.js";

const theme = createTheme({ noColor: true });

const sections: PanelSection[] = [
  {
    title: "Runs",
    rows: [
      { id: "a", label: "Alpha", meta: "running", badge: "accent", tone: "accent" },
      { id: "b", label: "Beta", meta: "failed", badge: "danger", tone: "danger" },
    ],
  },
  { title: "Empty", rows: [] },
  {
    title: "Other",
    rows: [{ id: "c", label: "Gamma", meta: "" }],
  },
];

function options(overrides: Partial<PanelOptions> = {}): PanelOptions {
  return {
    title: "Teams",
    help: "j/k select · Enter open",
    sections,
    selectedIndex: 0,
    detail: ["Row detail"],
    width: 100,
    height: 10,
    styler: theme.styler,
    palette: theme.palette,
    glyphs: theme.glyphs,
    ...overrides,
  };
}

describe("panel", () => {
  it("flattens rows in section order, skipping empty sections", () => {
    expect(panelRows(sections).map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("fills exactly the requested rectangle, every row padded to the width", () => {
    const lines = renderPanel(options());
    expect(lines).toHaveLength(10);
    for (const line of lines) expect(visibleWidth(line)).toBe(100);
  });

  it("puts the title and help on the first row", () => {
    const first = stripAnsi(renderPanel(options())[0] ?? "");
    expect(first).toContain("Teams");
    expect(first).toContain("j/k select");
  });

  it("marks the selected row and draws its detail in the right column", () => {
    const text = renderPanel(options())
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(text).toContain(`${theme.glyphs.selected} Alpha`);
    expect(text).toContain("Row detail");
    const rows = renderPanel(options()).map((line) => stripAnsi(line));
    const detailRow = rows.findIndex((row) => row.includes("Row detail"));
    const alphaRow = rows.findIndex((row) => row.includes("Alpha"));
    expect(detailRow).toBeGreaterThanOrEqual(1);
    expect(alphaRow).toBeGreaterThanOrEqual(1);
    // The detail sits right of the list column on its row.
    const detailColumn = rows[detailRow]?.indexOf("Row detail") ?? 0;
    expect(detailColumn).toBeGreaterThan(34);
  });

  it("moves the selection and the detail with it", () => {
    const text = renderPanel(options({ selectedIndex: 2, detail: ["Third"] }))
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(text).toContain(`${theme.glyphs.selected} Gamma`);
    expect(text).toContain("Third");
    expect(text).not.toContain(`${theme.glyphs.selected} Alpha`);
  });

  it("clamps an out-of-range selection instead of throwing", () => {
    expect(() => renderPanel(options({ selectedIndex: 99 }))).not.toThrow();
  });

  it("stacks list over detail on a narrow screen", () => {
    const lines = renderPanel(options({ width: 60, height: 16 }));
    expect(lines).toHaveLength(16);
    for (const line of lines) expect(visibleWidth(line)).toBe(60);
    const text = lines.map((line) => stripAnsi(line)).join("\n");
    expect(text).toContain("Alpha");
    expect(text).toContain("Row detail");
  });

  it("gives a stacked detail the rows a short list does not need, and says how many that is", () => {
    const many: PanelSection = {
      title: "Many",
      rows: Array.from({ length: 40 }, (_, index) => ({ id: `r${index}`, label: "Row", meta: "" })),
    };
    const detail = Array.from({ length: 60 }, (_, index) => `line ${index + 1};`);
    for (const list of [[], sections, [many]]) {
      for (const [width, height] of [
        [60, 16],
        [60, 8],
        [120, 20],
      ] as const) {
        const seen = renderPanel(options({ sections: list, detail, width, height }))
          .map((line) => stripAnsi(line))
          .join("\n");
        const room = detailHeight(list, width, height);
        expect(seen).toContain(`line ${room};`);
        expect(seen).not.toContain(`line ${room + 1};`);
      }
    }
    expect(detailHeight(sections, 60, 30)).toBeGreaterThan(detailHeight([many], 60, 30));
    const whole = renderPanel(options({ width: 60, height: 30, selectedIndex: 0 })).join("\n");
    for (const label of ["Alpha", "Beta", "Gamma"]) expect(whole).toContain(label);
  });

  it("says Loading… while a first load is in flight, and Nothing here yet when empty", () => {
    const loading = renderPanel(options({ sections: [], loading: true }))
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(loading).toContain("Loading…");
    const empty = renderPanel(options({ sections: [], loading: false }))
      .map((line) => stripAnsi(line))
      .join("\n");
    expect(empty).toContain("Nothing here yet.");
  });

  it("shows an error on the last row", () => {
    const lines = renderPanel(options({ error: "server unreachable" }));
    expect(stripAnsi(lines[9] ?? "")).toContain("server unreachable");
  });

  it("keeps the selected row visible when the list is longer than the viewport", () => {
    const many: PanelSection = {
      title: "Many",
      rows: Array.from({ length: 40 }, (_, index) => ({
        id: `r${index}`,
        label: `Row ${index}`,
        meta: "",
      })),
    };
    const lines = renderPanel(
      options({ sections: [many], selectedIndex: 30, width: 40, height: 10 }),
    );
    const text = lines.map((line) => stripAnsi(line)).join("\n");
    expect(text).toContain("Row 30");
    expect(text).not.toContain("Row 0 ");
  });

  it("wraps detail text to the column", () => {
    const wrapped = detailLines(["one two three four five six"], 10).map((line) => stripAnsi(line));
    expect(wrapped.every((line) => line.length <= 10)).toBe(true);
    expect(wrapped.join(" ")).toBe("one two three four five six");
  });
});
