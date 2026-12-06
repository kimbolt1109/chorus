import { describe, expect, it } from "vitest";

import { diffStat, parseUnifiedDiff } from "./Diff";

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
