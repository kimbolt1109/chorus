import { describe, expect, it } from "vitest";

import type { DiffOptions } from "@/domain/git/workspaceGit.js";
import { GitError } from "@/infrastructure/git-core/gitError.js";
import {
  buildDiff,
  parseDiffSummary,
  parsePatchFiles,
  splitPatches,
  truncateBytes,
  type DiffEntry,
} from "./diffParser.js";

const META = ":100644 100644 1111111 2222222";

function z(...tokens: string[]): string {
  return `${tokens.join("\0")}\0`;
}

function entry(overrides: Partial<DiffEntry> = {}): DiffEntry {
  return {
    path: "a.txt",
    kind: "modify",
    additions: 1,
    deletions: 0,
    binary: false,
    ...overrides,
  };
}

describe("parseDiffSummary", () => {
  it("reads kinds from the raw block and counts from the numstat block", () => {
    const output = z(
      ":000000 100644 0000000 2222222 A",
      "new file.txt",
      `${META} M`,
      "kept.txt",
      ":100644 000000 1111111 0000000 D",
      "gone.txt",
      "3\t0\tnew file.txt",
      "2\t1\tkept.txt",
      "0\t4\tgone.txt",
    );
    expect(parseDiffSummary(output)).toEqual([
      { path: "new file.txt", kind: "add", additions: 3, deletions: 0, binary: false },
      { path: "kept.txt", kind: "modify", additions: 2, deletions: 1, binary: false },
      { path: "gone.txt", kind: "delete", additions: 0, deletions: 4, binary: false },
    ]);
  });

  it("reads a rename with both paths", () => {
    const output = z(
      `${META} R092`,
      "old name.txt",
      "new name.txt",
      "1\t0\t",
      "old name.txt",
      "new name.txt",
    );
    expect(parseDiffSummary(output)).toEqual([
      {
        path: "new name.txt",
        oldPath: "old name.txt",
        kind: "rename",
        additions: 1,
        deletions: 0,
        binary: false,
      },
    ]);
  });

  it("marks files git counts with dashes as binary with zero counts", () => {
    const output = z(":000000 100644 0000000 2222222 A", "logo.png", "-\t-\tlogo.png");
    expect(parseDiffSummary(output)).toEqual([
      { path: "logo.png", kind: "add", additions: 0, deletions: 0, binary: true },
    ]);
  });

  it("does not mistake a path that looks like a raw or numstat record for one", () => {
    const output = z(`${META} M`, ":odd", `${META} M`, "1\t2\tx", "1\t1\t:odd", "4\t5\t1\t2\tx");
    const files = parseDiffSummary(output);
    expect(files.map((file) => file.path)).toEqual([":odd", "1\t2\tx"]);
    expect(files[1]).toMatchObject({ additions: 4, deletions: 5 });
  });

  it("treats a type change as a modification", () => {
    expect(parseDiffSummary(z(`${META} T`, "link", "1\t1\tlink"))[0]?.kind).toBe("modify");
  });

  it("returns nothing for an empty diff", () => {
    expect(parseDiffSummary("")).toEqual([]);
  });

  it("throws a GitError when the counts do not match the file list", () => {
    expect(() => parseDiffSummary(z(`${META} M`, "a.txt"))).toThrow(GitError);
    expect(() => parseDiffSummary(z("1\t1\ta.txt"))).toThrow(GitError);
  });
});

describe("splitPatches", () => {
  const first = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-x\n+y\n";
  const second = "diff --git a/b.txt b/b.txt\nnew file mode 100644\n";

  it("splits one text per file in order", () => {
    expect(splitPatches(first + second)).toEqual([first, second]);
  });

  it("keeps a content line that merely mentions diff --git inside its file", () => {
    const tricky = "diff --git a/c b/c\n@@ -0,0 +1 @@\n+diff --git a/x b/x\n";
    expect(splitPatches(tricky + second)).toEqual([tricky, second]);
  });

  it("joins the two sections git prints for a type change", () => {
    const delete_ = "diff --git a/link b/link\ndeleted file mode 100644\n";
    const create = "diff --git a/link b/link\nnew file mode 120000\n";
    expect(splitPatches(delete_ + create + second)).toEqual([delete_ + create, second]);
  });

  it("returns nothing for empty output", () => {
    expect(splitPatches("")).toEqual([]);
  });
});

describe("truncateBytes", () => {
  it("returns short text unchanged", () => {
    expect(truncateBytes("abc\n", 10)).toEqual({ text: "abc\n", truncated: false });
  });

  it("cuts at the last whole line within the limit", () => {
    expect(truncateBytes("one\ntwo\nthree\n", 10)).toEqual({ text: "one\ntwo\n", truncated: true });
  });

  it("never splits a multi-byte character", () => {
    expect(truncateBytes("éé\néé\n", 8)).toEqual({ text: "éé\n", truncated: true });
  });

  it("keeps nothing when not even one line fits", () => {
    expect(truncateBytes("a single long line", 5)).toEqual({ text: "", truncated: true });
  });

  it("returns an empty patch when there is no room at all", () => {
    expect(truncateBytes("abc", 0)).toEqual({ text: "", truncated: true });
  });
});

describe("buildDiff", () => {
  const limits: DiffOptions = {};

  it("pairs each entry with its patch and records the base ref", () => {
    const diff = buildDiff("HEAD", [entry()], ["diff --git a/a.txt b/a.txt\n"], limits);
    expect(diff).toEqual({
      baseRef: "HEAD",
      files: [{ ...entry(), patch: "diff --git a/a.txt b/a.txt\n", truncated: false }],
    });
  });

  it("gives binary files an empty patch that is not truncated", () => {
    const diff = buildDiff(null, [entry({ binary: true })], ["Binary files differ\n"], limits);
    expect(diff.files[0]).toMatchObject({ patch: "", binary: true, truncated: false });
  });

  it("truncates a file over maxFileBytes", () => {
    const diff = buildDiff(null, [entry()], ["l1\nl2\nl3\n"], { ...limits, maxFileBytes: 6 });
    expect(diff.files[0]).toMatchObject({ patch: "l1\nl2\n", truncated: true });
  });

  it("drops patches once maxTotalBytes is spent but keeps the counts", () => {
    const entries = [entry({ path: "a" }), entry({ path: "b", additions: 7 })];
    const diff = buildDiff(null, entries, ["aaaa\n", "bbbb\n"], { ...limits, maxTotalBytes: 6 });
    expect(diff.files[0]).toMatchObject({ patch: "aaaa\n", truncated: false });
    expect(diff.files[1]).toMatchObject({ patch: "", truncated: true, additions: 7 });
  });

  it("truncates every text file when the patch text was unavailable", () => {
    const diff = buildDiff(null, [entry(), entry({ binary: true })], null, limits);
    expect(diff.files.map((file) => file.truncated)).toEqual([true, false]);
  });

  it("cuts a file at 256 KiB and the whole diff at 4 MiB when no limits are given", () => {
    const line = `${"x".repeat(1023)}\n`;
    const big = line.repeat(300);
    const single = buildDiff(null, [entry()], [big]);
    expect(single.files[0]?.truncated).toBe(true);
    expect(Buffer.byteLength(single.files[0]?.patch ?? "")).toBe(256 * 1024);

    const entries = Array.from({ length: 20 }, (_, index) => entry({ path: `f${index}` }));
    const many = buildDiff(
      null,
      entries,
      entries.map(() => line.repeat(250)),
    );
    const kept = many.files.reduce((total, file) => total + Buffer.byteLength(file.patch), 0);
    expect(kept).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(many.files.at(-1)).toMatchObject({ patch: "", truncated: true });
  });

  it("throws when patches and entries disagree", () => {
    expect(() => buildDiff(null, [entry()], [], limits)).toThrow(GitError);
  });
});

describe("parsePatchFiles", () => {
  it("decodes multi-byte UTF-8 octal paths, records rename oldPath, and separates header metadata from hunk lines", () => {
    const patch = [
      'diff --git "a/caf\\303\\251.txt" "b/docs/caf\\303\\251.txt"',
      "similarity index 80%",
      'rename from "caf\\303\\251.txt"',
      'rename to "docs/caf\\303\\251.txt"',
      '--- "a/caf\\303\\251.txt"',
      '+++ "b/docs/caf\\303\\251.txt"',
      "@@ -1,2 +1,3 @@",
      "--- a literal line starting with three dashes",
      "+++ a literal added line starting with three pluses",
      "+--- /dev/null",
      " context",
      "",
    ].join("\n");

    const files = parsePatchFiles(patch);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      path: "docs/café.txt",
      oldPath: "café.txt",
      kind: "rename",
      additions: 2,
      deletions: 1,
      binary: false,
    });
  });
});
