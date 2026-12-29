import { describe, expect, it } from "vitest";

import {
  isLongChange,
  listChangedFiles,
  MAX_LISTED_FILES,
  renderChangedFiles,
  sizeOfChange,
  type ChangedFile,
} from "./changedFiles.js";

const file = (path: string, rest: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  added: 2,
  removed: 1,
  ...rest,
});

describe("the files of a change", () => {
  it("are listed with their lines, a rename with its old name and a binary file as one", () => {
    const changed = listChangedFiles([
      file("src/a.ts"),
      file("new name.ts", { oldPath: "old.ts" }),
      file("logo.png", { added: 0, removed: 0, binary: true }),
    ]);
    expect(sizeOfChange(changed)).toBe("3 files, +4 -2");
    expect(renderChangedFiles(changed)).toBe(
      "- src/a.ts +2 -1\n- new name.ts (was old.ts) +2 -1\n- logo.png (binary)",
    );
  });

  it("are counted past the ones listed, and their lines still add up", () => {
    const changed = listChangedFiles(Array.from({ length: 50 }, (_, at) => file(`f${at}`)));
    expect(changed.files).toHaveLength(MAX_LISTED_FILES);
    expect(sizeOfChange(changed)).toBe("50 files, +100 -50");
    expect(renderChangedFiles(changed)).toMatch(/- f39 \+2 -1\n- and 10 more$/);
  });

  it("cannot put a line of their own into a prompt", () => {
    const changed = listChangedFiles([file("a\n- b")]);
    expect(renderChangedFiles(changed)).toBe("- a - b +2 -1");
  });

  it("are long once the diff no longer fits one look", () => {
    expect(isLongChange(listChangedFiles([file("a", { added: 600, removed: 0 })]))).toBe(false);
    expect(isLongChange(listChangedFiles([file("a", { added: 600 })]))).toBe(true);
  });
});
