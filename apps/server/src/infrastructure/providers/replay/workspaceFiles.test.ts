import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  changeKindFor,
  resolveInsideWorkspace,
  resolveWorkspaceTarget,
  writeWorkspaceFile,
} from "./workspaceFiles.js";

let cwd: string;
let outside: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "replay-workspace-unit-"));
  outside = mkdtempSync(join(tmpdir(), "replay-outside-unit-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

/** A junction on Windows (no privilege needed); a directory symlink elsewhere. */
function linkDirectory(target: string, link: string): void {
  symlinkSync(target, link, "junction");
}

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

describe("resolveWorkspaceTarget", () => {
  it("resolves a plain path inside the workspace", async () => {
    expect(await resolveWorkspaceTarget(cwd, join("src", "a.ts"))).toBe(join(cwd, "src", "a.ts"));
  });

  it("refuses a path that goes through a junction pointing outside the workspace", async () => {
    linkDirectory(outside, join(cwd, "link"));
    expect(await resolveWorkspaceTarget(cwd, join("link", "x.txt"))).toBeNull();
    expect(await changeKindFor(cwd, join("link", "x.txt"))).toBe("refused");
  });

  it("refuses a write through an outside junction and leaves the outside folder untouched", async () => {
    linkDirectory(outside, join(cwd, "link"));
    await expect(writeWorkspaceFile(cwd, join("link", "x.txt"), "x")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(existsSync(join(outside, "x.txt"))).toBe(false);
  });

  it("accepts a junction whose target stays inside the workspace", async () => {
    mkdirSync(join(cwd, "real"));
    linkDirectory(join(cwd, "real"), join(cwd, "alias"));
    await writeWorkspaceFile(cwd, join("alias", "note.txt"), "inside\n");
    expect(readFileSync(join(cwd, "real", "note.txt"), "utf8")).toBe("inside\n");
  });

  it("refuses a dangling junction at the target itself", async () => {
    linkDirectory(join(outside, "missing"), join(cwd, "dangling"));
    expect(await resolveWorkspaceTarget(cwd, "dangling")).toBeNull();
    await expect(writeWorkspaceFile(cwd, "dangling", "x")).rejects.toBeInstanceOf(ValidationError);
    expect(existsSync(join(outside, "missing"))).toBe(false);
  });

  it("refuses a path under a dangling junction without creating anything outside", async () => {
    linkDirectory(join(outside, "missing"), join(cwd, "dangling"));
    expect(await resolveWorkspaceTarget(cwd, join("dangling", "x.txt"))).toBeNull();
    expect(existsSync(join(outside, "missing"))).toBe(false);
  });
});
