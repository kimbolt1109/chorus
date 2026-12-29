import { describe, expect, it } from "vitest";

import { previewDiff } from "./diffPreview.js";

const removed = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => `-old ${from + index}`);

describe("previewDiff", () => {
  it("shows what is written when a long text goes away before it", () => {
    const diff = [
      "--- a/x",
      "+++ b/x",
      "@@ -1,41 +1,3 @@ Replaces the file",
      " top",
      ...removed(2, 41),
      "\\ No newline at end of file",
      "+new 1",
      "+new 2",
      "",
    ].join("\n");
    expect(previewDiff(diff, 12)).toBe(
      [
        "--- a/x",
        "+++ b/x",
        "@@ -1,41 +1,3 @@ Replaces the file",
        " top",
        "-old 2",
        "-old 3",
        "-old 4",
        "@@ -42,0 +2,2 @@ 37 more removed lines",
        "+new 1",
        "+new 2",
        "",
      ].join("\n"),
    );
  });

  it("keeps the names of the files that follow, which look like removed lines", () => {
    const file = (name: string) => [
      `--- a/${name}`,
      `+++ b/${name}`,
      "@@ -1,6 +0,0 @@",
      ...removed(1, 6),
    ];
    const lines = previewDiff([...file("x"), ...file("y")].join("\n"), 12).split("\n");
    expect(lines).toContain("--- a/y");
    expect(lines.filter((line) => line.endsWith("3 more removed lines"))).toHaveLength(2);
  });

  it("leaves a diff alone that fits, or that is none", () => {
    const small = ["@@ -1,5 +1 @@", ...removed(1, 5), "+new"].join("\n");
    expect(previewDiff(small, 12)).toBe(small);
    const other = removed(1, 40).join("\n");
    expect(previewDiff(other, 12)).toBe(other);
  });
});
