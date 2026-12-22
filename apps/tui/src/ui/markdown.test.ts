import { describe, expect, it } from "vitest";

import { createAnsiStyler } from "./ansi.js";
import { markdownPlain, renderMarkdown } from "./markdown.js";
import { DARK_PALETTE } from "./theme.js";

const styler = createAnsiStyler(true);
const options = { width: 40, styler, palette: DARK_PALETTE };

describe("markdown", () => {
  it("renders headings, bullets and quotes without their markers", () => {
    expect(markdownPlain("# Title\n- one\n- two\n> quoted", options)).toEqual([
      "Title",
      "• one",
      "• two",
      "│ quoted",
    ]);
  });

  it("keeps fenced code verbatim and drops the fence markers", () => {
    expect(markdownPlain("```ts\nconst a = 1;\n```", options)).toEqual(["ts", "│ const a = 1;"]);
  });

  it("wraps paragraphs to the width, indenting continuation lines", () => {
    const lines = markdownPlain("alpha beta gamma delta epsilon", { ...options, width: 16 });
    expect(lines).toEqual(["alpha beta gamma", "delta epsilon"]);
  });

  it("wraps a bullet under its own text, not under the marker", () => {
    const lines = markdownPlain("- alpha beta gamma delta", { ...options, width: 16 });
    expect(lines).toEqual(["• alpha beta", "  gamma delta"]);
  });

  it("keeps inline code and links as text, dropping link syntax", () => {
    expect(markdownPlain("use `pnpm test` then [docs](https://x.test/a)", options)).toEqual([
      "use pnpm test then docs",
      "(https://x.test/a)",
    ]);
  });

  it("hard-splits a word longer than the line", () => {
    expect(markdownPlain("abcdefghij", { ...options, width: 4 })).toEqual(["abcd", "efgh", "ij"]);
  });

  it("renders a horizontal rule as the full width", () => {
    const [line] = markdownPlain("---", { ...options, width: 10 });
    expect(line).toBe("─".repeat(10));
  });

  it("renders a markdown table with box-drawn grid borders", () => {
    const lines = markdownPlain(
      "| Sidebar | Prompt |\n| --- | --- |\n| Left, 28 cells | Rounded box |\n| Right, 42 cells | Open composer |",
      { ...options, width: 60 },
    );
    expect(lines[0]).toMatch(/^┌─+┬─+┐$/);
    expect(lines[1]).toContain("Sidebar");
    expect(lines[2]).toMatch(/^├─+┼─+┤$/);
    expect(lines[3]).toContain("Left, 28 cells");
    expect(lines[5]).toMatch(/^└─+┴─+┘$/);
    for (const line of lines) expect(line.length).toBeGreaterThan(0);
  });

  it("right-aligns numeric columns and truncates cells that exceed the width", () => {
    const lines = markdownPlain(
      "| Name | Count |\n| :--- | ---: |\n| alpha | 42 |\n| a very long cell name that will not fit | 9 |",
      { ...options, width: 30 },
    );
    const numeric = lines.find((line) => line.includes("42")) ?? "";
    expect(numeric).toMatch(/ 42 │$/);
    expect(lines.some((line) => line.includes("…"))).toBe(true);
  });

  it("keeps a table inside the requested width", () => {
    const lines = markdownPlain(
      "| One | Two | Three |\n| --- | --- | --- |\n| aaaaaaaaaa | bbbbbbbbbb | cccccccccc |",
      { ...options, width: 24 },
    );
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(24);
  });

  it("emits escapes when colour is on, and none when it is off", () => {
    const coloured = renderMarkdown("**bold** and `code`", {
      ...options,
      styler: createAnsiStyler(false),
    });
    expect(coloured.join("\n")).toContain("\x1b[1m");
    expect(renderMarkdown("**bold**", options).join("\n")).not.toContain("\x1b[");
  });
});
