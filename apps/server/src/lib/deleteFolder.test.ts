import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { holdOpen } from "@tests/support/holdOpen.js";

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

  it("deletes files that are read-only, as those of a repository are", async () => {
    chmodSync(aFile("gone", "objects", "pack.idx"), 0o444);

    await deleteFolder(join(root, "gone"));

    expect(existsSync(join(root, "gone"))).toBe(false);
  });

  it("leaves a folder alone that is itself a link", async () => {
    const outside = aFile("owner", "precious.txt");
    symlinkSync(join(root, "owner"), join(root, "link"), "junction");

    await deleteFolder(join(root, "link"));

    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(root, "link"))).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "deletes everything but what is in use, and then rejects",
    async () => {
      aFile("gone", "apps", "web", "index.html");
      aFile("gone", "node_modules", "big", "index.js");
      aFile("gone", "readme.txt");
      const release = await holdOpen(join(root, "gone", "apps", "web"), 60_000);

      try {
        await expect(deleteFolder(join(root, "gone"))).rejects.toThrow(/EBUSY|EPERM/);
        const left = readdirSync(join(root, "gone"), { recursive: true });
        expect(left.sort()).toEqual(["apps", join("apps", "web")]);
      } finally {
        await release();
      }
    },
    60_000,
  );

  it("rejects when the folder is not there", async () => {
    await expect(deleteFolder(join(root, "nowhere"))).rejects.toThrow("ENOENT");
  });
});
