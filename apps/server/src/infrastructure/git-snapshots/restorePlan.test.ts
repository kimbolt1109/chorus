import { describe, expect, it } from "vitest";

import { filesListed, orderRemovals, planRestore } from "./restorePlan.js";

const SHA = "1111111111111111111111111111111111111111";
const ZERO = "0000000000000000000000000000000000000000";

function raw(oldMode: string, newMode: string, status: string, path: string): string {
  return `:${oldMode} ${newMode} ${SHA} ${ZERO} ${status}\0${path}\0`;
}

describe("planRestore", () => {
  it("sorts changes into files to write back and files to delete", () => {
    const plan = planRestore(
      raw("100644", "000000", "D", "created since.txt") +
        raw("000000", "100644", "A", "deleted since.txt") +
        raw("100644", "100755", "M", "edited since.sh"),
    );
    expect(plan).toEqual({
      write: ["deleted since.txt", "edited since.sh"],
      lacking: ["deleted since.txt"],
      delete: ["created since.txt"],
      retype: [],
      ignoreRulesDiffer: false,
    });
  });

  it("lists a type change both to delete first and to write", () => {
    const plan = planRestore(raw("100644", "120000", "T", "link"));
    expect(plan.retype).toEqual(["link"]);
    expect(plan.write).toEqual(["link"]);
    expect(plan.delete).toEqual([]);
  });

  it("skips gitlinks on either side so a repository is never deleted or overwritten", () => {
    const plan = planRestore(
      raw("160000", "000000", "D", "nested") +
        raw("000000", "160000", "A", "submodule") +
        raw("160000", "160000", "M", "moved submodule") +
        raw("160000", "100644", "T", "was a repository"),
    );
    expect(plan).toMatchObject({ write: [], delete: [], retype: [] });
  });

  it("flags a changed .gitignore at any depth, even one that is not restored itself", () => {
    expect(planRestore(raw("100644", "100644", "M", ".gitignore")).ignoreRulesDiffer).toBe(true);
    expect(planRestore(raw("100644", "000000", "D", "a/b/.gitignore")).ignoreRulesDiffer).toBe(
      true,
    );
    expect(planRestore(raw("100644", "100644", "M", "a/not.gitignore")).ignoreRulesDiffer).toBe(
      false,
    );
  });

  it("returns an empty plan for no changes", () => {
    expect(planRestore("")).toEqual({
      write: [],
      lacking: [],
      delete: [],
      retype: [],
      ignoreRulesDiffer: false,
    });
  });
});

describe("orderRemovals", () => {
  it("puts a file standing where a folder is due before the writes", () => {
    const result = orderRemovals(["folder", "other.txt"], ["folder/inside.txt"]);
    expect(result).toEqual({ beforeWrite: ["folder"], afterWrite: ["other.txt"] });
  });

  it("puts a folder's content standing where a file is due before the writes", () => {
    const result = orderRemovals(["flip/now inside.txt", "flip/deeper/x.txt"], ["flip"]);
    expect(result.beforeWrite).toEqual(["flip/now inside.txt", "flip/deeper/x.txt"]);
    expect(result.afterWrite).toEqual([]);
  });

  it("puts a retyped path before the writes", () => {
    expect(orderRemovals(["link"], ["link"]).beforeWrite).toEqual(["link"]);
  });

  it("puts a removal that differs from a write only in case before the writes", () => {
    const result = orderRemovals(["NOTES.md", "other.txt"], ["notes.md"]);
    expect(result).toEqual({ beforeWrite: ["NOTES.md"], afterWrite: ["other.txt"] });
  });

  it("puts a file before the writes when a folder of that name differing in case is due", () => {
    const result = orderRemovals(["Folder"], ["folder/inside.txt"]);
    expect(result.beforeWrite).toEqual(["Folder"]);
  });

  it("puts a folder's content before the writes when a file of that name differing in case is due", () => {
    const result = orderRemovals(["FLIP/inside.txt"], ["flip"]);
    expect(result.beforeWrite).toEqual(["FLIP/inside.txt"]);
  });

  it("puts a removal in a folder renamed only by case before the write of the same file", () => {
    const result = orderRemovals(["Docs/Guide.md", "Docs/other.md"], ["docs/guide.md"]);
    expect(result).toEqual({ beforeWrite: ["Docs/Guide.md"], afterWrite: ["Docs/other.md"] });
  });

  it("leaves unrelated removals for after the writes", () => {
    const result = orderRemovals(["a/b.txt", "c.txt"], ["a/other.txt", "d/e.txt"]);
    expect(result).toEqual({ beforeWrite: [], afterWrite: ["a/b.txt", "c.txt"] });
  });
});

describe("filesListed", () => {
  it("reads the files of an index or a tree, and leaves other repositories out", () => {
    const index = "100644 abc 0\tsrc/a b.ts\x00160000 def 0\ttools/nested\x00";
    expect(filesListed(index)).toEqual(["src/a b.ts"]);
    expect(filesListed("100755 blob abc\trun.sh\x00")).toEqual(["run.sh"]);
    expect(filesListed("")).toEqual([]);
  });
});
