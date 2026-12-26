import { describe, expect, it } from "vitest";

import { DIFF_MAX, limitDiff, renderDiff, type DiffHunk } from "./unifiedDiff.js";

const HEADER = "--- a/x\n+++ b/x\n";

function repeated(mark: string, count: number, text: string = "line"): string[] {
  return Array.from({ length: count }, (_, index) => `${mark}${text} ${index}`);
}

function hunk(oldStart: number, newStart: number, lines: string[]): DiffHunk {
  return {
    oldStart,
    oldLines: lines.filter((line) => !line.startsWith("+")).length,
    newStart,
    newLines: lines.filter((line) => !line.startsWith("-")).length,
    lines,
  };
}

describe("renderDiff", () => {
  it("writes the hunks as they are when they fit", () => {
    expect(renderDiff(HEADER, [hunk(3, 3, [" a", "-old", "+new"]), hunk(9, 9, ["+x"])])).toEqual({
      diff: `${HEADER}@@ -3,2 +3,2 @@\n a\n-old\n+new\n@@ -9,0 +9,1 @@\n+x\n`,
      truncated: false,
    });
    expect(renderDiff(HEADER, [hunk(1, 1, [" a"])], "A note").diff).toContain("@@ A note\n a\n");
  });

  it("cuts inside each long run, says how much is missing and keeps the line numbers right", () => {
    const { diff, truncated } = renderDiff(HEADER, [
      hunk(1, 1, ["-early", "+first"]),
      hunk(10, 10, [
        " before",
        ...repeated("-", 20_000, "old text"),
        ...repeated("+", 20_000, "new text"),
        " after",
      ]),
      hunk(50_000, 50_000, ["-late", "+last"]),
    ]);
    expect(truncated).toBe(true);
    expect(diff.length).toBeLessThanOrEqual(DIFF_MAX);
    for (const line of ["-early", "+first", "-old text 0", "+new text 0", " after", "-late"]) {
      expect(diff).toContain(`\n${line}\n`);
    }
    const removed = diff.match(/^-old text/gm)?.length ?? 0;
    const added = diff.match(/^\+new text/gm)?.length ?? 0;
    expect(Math.abs(removed - added)).toBeLessThan(10);
    expect(diff).toContain(
      `\n@@ -20010,0 +11,${added} @@ ${(20_000 - removed).toLocaleString("en-US")} removed lines left out\n+new text 0\n`,
    );
    expect(diff).toContain(
      `\n@@ -20011,1 +20011,1 @@ ${(20_000 - added).toLocaleString("en-US")} added lines left out\n after\n`,
    );
  });

  it("says how many changed lines are missing when there are too many places to show", () => {
    const hunks = Array.from({ length: 3000 }, (_, index) =>
      hunk(index * 10 + 1, index * 10 + 1, [`-${"a".repeat(300)}`, `+${"b".repeat(300)}`]),
    );
    const { diff, truncated } = renderDiff(HEADER, hunks);
    const shown = diff.match(/^[-+][ab]/gm)?.length ?? 0;
    expect(truncated).toBe(true);
    expect(diff.length).toBeLessThanOrEqual(DIFF_MAX);
    expect(shown).toBeGreaterThan(200);
    expect(diff.trimEnd().split("\n").at(-1)).toContain(
      `${(6000 - shown).toLocaleString("en-US")} changed lines left out`,
    );
  });

  it("shortens a single line that is too long on its own", () => {
    const { diff, truncated } = renderDiff(HEADER, [
      hunk(1, 1, [`-${"a".repeat(DIFF_MAX)}`, `+${"b".repeat(DIFF_MAX)}`]),
    ]);
    expect(truncated).toBe(true);
    expect(diff.length).toBeLessThanOrEqual(DIFF_MAX);
    expect(diff).toMatch(/^-a+… \([\d,]+ more characters\)$/m);
    expect(diff).toMatch(/^\+b+… \([\d,]+ more characters\)$/m);
  });
});

describe("limitDiff", () => {
  it("returns a diff that fits unchanged", () => {
    const diff = `${HEADER}@@ -1 +1 @@\n-a\n+b\n`;
    expect(limitDiff(diff)).toEqual({ diff, truncated: false });
  });

  it("cuts a diff that comes as text the same way as one built from hunks", () => {
    const hunks = [
      hunk(1, 1, ["-early", "+first"]),
      hunk(10, 10, [...repeated("-", 20_000), ...repeated("+", 20_000)]),
      hunk(40_000, 40_000, [" x", "+last", "\\ No newline at end of file"]),
    ];
    const text =
      HEADER +
      hunks
        .map(
          ({ oldStart, oldLines, newStart, newLines, lines }) =>
            `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@ function name()\n${lines.join("\n")}\n`,
        )
        .join("");
    expect(limitDiff(text)).toEqual(renderDiff(HEADER, hunks));
  });

  it("keeps the start of a text that has no hunks", () => {
    const { diff, truncated } = limitDiff(`begin ${"x".repeat(DIFF_MAX)}`);
    expect(truncated).toBe(true);
    expect(diff).toHaveLength(DIFF_MAX);
    expect(diff.startsWith("begin x")).toBe(true);
  });
});
