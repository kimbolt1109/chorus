import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { buildSplitRows, diffLineWords, diffStat, DiffView, parseUnifiedDiff } from "./Diff";

describe("parseUnifiedDiff", () => {
  it("numbers added, removed and context lines from the hunk header", () => {
    const diff = ["@@ -10,3 +20,4 @@", " keep", "-old", "+new", "+another"].join("\n");

    expect(parseUnifiedDiff(diff).map((row) => [row.kind, row.old, row.new, row.text])).toEqual([
      ["hunk", null, null, "@@ -10,3 +20,4 @@"],
      ["ctx", 10, 20, "keep"],
      ["del", 11, null, "old"],
      ["add", null, 21, "new"],
      ["add", null, 22, "another"],
    ]);
  });

  it("marks file headers as meta and never counts them as changes", () => {
    const diff = ["--- a/x.ts", "+++ b/x.ts", "+one"].join("\n");

    expect(parseUnifiedDiff(diff).map((row) => row.kind)).toEqual(["meta", "meta", "add"]);
  });

  it("tolerates a truncated diff with no closing hunk", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("+only a plus").map((row) => row.kind)).toEqual(["add"]);
  });
});

describe("diffStat", () => {
  it("counts added and removed lines but not headers", () => {
    const diff = ["--- a/x.ts", "+++ b/x.ts", "+one", "+two", "-old", " ctx"].join("\n");

    expect(diffStat(diff)).toEqual({ added: 2, removed: 1 });
  });

  it("returns zero for an empty diff", () => {
    expect(diffStat("")).toEqual({ added: 0, removed: 0 });
  });
});

describe("diffLineWords", () => {
  it("highlights only the changed tokens between two lines", () => {
    const { oldSpans, newSpans } = diffLineWords(
      "const limit = HIGH_WATER;",
      "const limit = LOW_WATER;",
    );
    expect(oldSpans).toEqual([
      { text: "const limit = ", changed: false },
      { text: "HIGH_WATER", changed: true },
      { text: ";", changed: false },
    ]);
    expect(newSpans).toEqual([
      { text: "const limit = ", changed: false },
      { text: "LOW_WATER", changed: true },
      { text: ";", changed: false },
    ]);
  });
});

describe("buildSplitRows", () => {
  it("pairs removed and added blocks side by side and pads uneven counts", () => {
    const rows = parseUnifiedDiff(
      ["@@ -1,2 +1,3 @@", " ctx", "-const a = 1;", "+const a = 2;", "+const b = 3;"].join("\n"),
    );
    const split = buildSplitRows(rows);
    expect(split).toHaveLength(4);
    expect(split[0]).toEqual({ kind: "hunk", text: "@@ -1,2 +1,3 @@" });
    expect(split[1]).toMatchObject({
      kind: "pair",
      left: { num: 1, kind: "ctx", text: "ctx" },
      right: { num: 1, kind: "ctx", text: "ctx" },
    });
    expect(split[2]).toMatchObject({
      kind: "pair",
      left: { num: 2, kind: "del", text: "const a = 1;" },
      right: { num: 2, kind: "add", text: "const a = 2;" },
    });
    expect(split[3]).toMatchObject({
      kind: "pair",
      left: { num: null, kind: "empty", text: "" },
      right: { num: 3, kind: "add", text: "const b = 3;" },
    });
  });
});

describe("DiffView", () => {
  it("renders accessible table headers and word highlights in both unified and split modes", () => {
    const diff = ["@@ -1,1 +1,1 @@", "-const a = 1;", "+const a = 2;"].join("\n");
    const unified = renderToStaticMarkup(createElement(DiffView, { diff, mode: "unified" }));
    expect(unified).toContain('<thead class="sr-only">');
    expect(unified).toContain("Old line");
    expect(unified).toContain("New line");
    expect(unified).toContain('class="w-del">1</span>');
    expect(unified).toContain('class="w-add">2</span>');

    const split = renderToStaticMarkup(createElement(DiffView, { diff, mode: "split" }));
    expect(split).toContain("diff--split");
    expect(split).toContain("Old code");
    expect(split).toContain("New code");
    expect(split).toContain('class="w-del">1</span>');
    expect(split).toContain('class="w-add">2</span>');
  });
});
