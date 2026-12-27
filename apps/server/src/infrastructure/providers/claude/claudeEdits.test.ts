import { NotFoundError } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { DIFF_MAX } from "@/infrastructure/providers/unifiedDiff.js";

import { editDiff, writeDiff } from "./claudeEdits.js";

const CWD = process.cwd();

describe("editDiff", () => {
  it("shows what an Edit takes out and puts in, without passing its lines off as the file's", () => {
    expect(
      editDiff("Edit", { file_path: "C:\\w\\ci.yml", old_string: "a\nb\n", new_string: "a\nc\n" }),
    ).toBe(
      "--- a/C:/w/ci.yml\n+++ b/C:/w/ci.yml\n" +
        "@@ -1,2 +1,2 @@ These are not the line numbers of the file\n a\n-b\n+c\n",
    );
  });

  it("says when every match in the file is replaced", () => {
    const input = { file_path: "a.ts", old_string: "x\n", new_string: "y\n", replace_all: true };
    expect(editDiff("Edit", input)).toContain(
      "@@ Every match in the file is replaced. These are not the line numbers of the file\n-x\n+y\n",
    );
  });

  it("shows every entry of a MultiEdit under one file", () => {
    const diff = editDiff("MultiEdit", {
      file_path: "a.ts",
      edits: [
        { old_string: "one\n", new_string: "1\n" },
        { old_string: "two\n", new_string: "2\n", replace_all: true },
      ],
    });
    expect(diff?.match(/^\+\+\+ /gm)).toHaveLength(1);
    expect(diff).toContain("-one\n+1\n@@ -1,1 +1,1 @@ Every match in the file is replaced.");
    expect(diff).toContain("-two\n+2\n");
  });

  it("says how many entries of a MultiEdit are too much to show", () => {
    const edits = Array.from({ length: 5 }, () => ({
      old_string: "",
      new_string: "x".repeat(DIFF_MAX / 2),
    }));
    const diff = editDiff("MultiEdit", { file_path: "a.ts", edits }) ?? "";
    expect(diff.length).toBeLessThan(DIFF_MAX * 1.1);
    expect(diff).toMatch(/@@ [34] more edits are not shown\n$/);
  });

  it.each([
    [{ new_source: "x = 1", cell_id: "c1" }, "Cell c1 is replaced\n+x = 1\n"],
    [{ new_source: "x = 1", edit_mode: "insert" }, "A cell is added\n+x = 1\n"],
    [{ new_source: "", cell_id: "c1", edit_mode: "delete" }, "Cell c1 is removed\n"],
    [{ new_source: "", cell_id: "c1" }, "Cell c1 is replaced, and is empty then\n"],
  ])("shows the source a NotebookEdit writes: %j", (input, shown) => {
    expect(editDiff("NotebookEdit", { notebook_path: "n.ipynb", ...input })).toContain(shown);
  });

  it.each([
    ["Edit", { file_path: "a.ts" }],
    ["Edit", { old_string: "a", new_string: "b" }],
    ["MultiEdit", { file_path: "a.ts", edits: [{ old_string: "a" }] }],
    ["MultiEdit", { file_path: "a.ts", edits: [] }],
    ["NotebookEdit", { notebook_path: "n.ipynb" }],
    ["Read", { file_path: "a.ts" }],
  ])("leaves %s with %j to its path", (tool, input) => {
    expect(editDiff(tool, input)).toBeUndefined();
  });
});

describe("writeDiff", () => {
  const found = (text: string, facts: { truncated?: boolean; binary?: boolean } = {}) =>
    vi.fn(async () => ({ text, truncated: false, binary: false, mtimeMs: 0, ...facts }));

  it("compares with the file it replaces, and says that it replaces it", async () => {
    const readFile = found("run: test\n");
    expect(await writeDiff("ci/a.yml", "run: evil\n", CWD, { files: { readFile } })).toBe(
      "--- a/ci/a.yml\n+++ b/ci/a.yml\n@@ -1,1 +1,1 @@ Replaces the file\n-run: test\n+run: evil\n",
    );
    expect(readFile).toHaveBeenCalledWith(CWD, expect.stringMatching(/^ci[\\/]a\.yml$/));
  });

  it("says that a file is new", async () => {
    const readFile = vi.fn().mockRejectedValue(new NotFoundError("File", "a"));
    expect(await writeDiff("a", "x\n", CWD, { files: { readFile } })).toBe(
      "--- /dev/null\n+++ b/a\n@@ -0,0 +1,1 @@ A new file\n+x\n",
    );
  });

  it.each([
    ["a large file", found("x\n", { truncated: true }), "Replaces a file that is too large"],
    ["a binary file", found("", { binary: true }), "Replaces a binary file"],
    ["a file it cannot read", vi.fn().mockRejectedValue(new Error("EPERM")), "any file there now"],
    ["a disk that does not answer", vi.fn(() => new Promise<never>(() => {})), "any file there"],
  ])("still shows the new text with %s", async (_, readFile, said) => {
    const diff = await writeDiff("a", "new\n", CWD, { files: { readFile }, timeLimitMs: 20 });
    expect(diff).toContain(said);
    expect(diff).toContain("+new\n");
    expect(diff).not.toContain("/dev/null");
  });

  it.each(["../other/a", "\\\\server\\share\\a"])(
    "does not touch the disk for %s, which is outside the project",
    async (path) => {
      const readFile = found("secret\n");
      const diff = await writeDiff(path, "new\n", CWD, { files: { readFile } });
      expect(diff).toContain("Outside this project; replaces any file there now\n+new\n");
      expect(readFile).not.toHaveBeenCalled();
    },
  );
});
