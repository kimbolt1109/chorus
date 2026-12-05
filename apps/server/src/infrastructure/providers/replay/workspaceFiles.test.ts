import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changeKindFor, resolveInsideWorkspace, writeWorkspaceFile } from "./workspaceFiles.js";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "replay-workspace-unit-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("resolveInsideWorkspace", () => {
  it("resolves a nested relative path under the workspace", () => {
    expect(resolveInsideWorkspace(cwd, join("src", "a.ts"))).toBe(join(cwd, "src", "a.ts"));
  });

  it("refuses a path that climbs out of the workspace", () => {
    expect(resolveInsideWorkspace(cwd, join("..", "sibling.txt"))).toBeNull();
    expect(resolveInsideWorkspace(cwd, join("a", "..", "..", "sibling.txt"))).toBeNull();
  });

  it("refuses an absolute path outside the workspace", () => {
    const outside = join(parse(cwd).root, "elsewhere", "file.txt");
    expect(resolveInsideWorkspace(cwd, outside)).toBeNull();
  });

  it("refuses the workspace directory itself", () => {
    expect(resolveInsideWorkspace(cwd, ".")).toBeNull();
  });

  it("accepts a file whose name merely starts with two dots", () => {
    expect(resolveInsideWorkspace(cwd, "..notes.txt")).toBe(join(cwd, "..notes.txt"));
  });
});

describe("changeKindFor", () => {
  it("reports a missing file as an addition", async () => {
    expect(await changeKindFor(cwd, "new.txt")).toBe("add");
  });

  it("reports an existing file as a modification", async () => {
    await writeWorkspaceFile(cwd, "old.txt", "x");
    expect(await changeKindFor(cwd, "old.txt")).toBe("modify");
  });

  it("reports an escaping path as refused", async () => {
    expect(await changeKindFor(cwd, join("..", "x.txt"))).toBe("refused");
  });
});

describe("writeWorkspaceFile", () => {
  it("creates missing folders and writes the content", async () => {
    await writeWorkspaceFile(cwd, join("deep", "dir", "note.md"), "# note\n");
    expect(readFileSync(join(cwd, "deep", "dir", "note.md"), "utf8")).toBe("# note\n");
  });

  it("refuses to write outside the workspace", async () => {
    await expect(writeWorkspaceFile(cwd, join("..", "escape.txt"), "x")).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});
