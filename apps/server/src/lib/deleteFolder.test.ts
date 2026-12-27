import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteFolder } from "./deleteFolder.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus delete "));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function aFile(...path: string[]): string {
  const file = join(root, ...path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "x");
  return file;
}

describe("deleteFolder", () => {
  it("deletes a folder whose paths are longer than Windows allows by default", async () => {
    const file = aFile("gone", "a".repeat(100), "b".repeat(100), "c".repeat(100), "file.txt");
    expect(file.length).toBeGreaterThan(300);

    await deleteFolder(join(root, "gone"));

    expect(existsSync(join(root, "gone"))).toBe(false);
  });

  it("deletes a link in the folder, and nothing of what it points to", async () => {
    const outside = aFile("owner", "sub", "precious.txt");
    aFile("gone", "deep", "file.txt");
    symlinkSync(join(root, "owner"), join(root, "gone", "deep", "node_modules"), "junction");

    await deleteFolder(join(root, "gone"));

    expect(existsSync(join(root, "gone"))).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it("leaves a folder alone that is itself a link", async () => {
    const outside = aFile("owner", "precious.txt");
    symlinkSync(join(root, "owner"), join(root, "link"), "junction");

    await deleteFolder(join(root, "link"));

    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(root, "link"))).toBe(true);
  });

  it("rejects when the folder is not there", async () => {
    await expect(deleteFolder(join(root, "nowhere"))).rejects.toThrow("ENOENT");
  });
});
