import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConflictError } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InstructionFiles } from "./instructionFiles.js";

let base: string;
let folder: string;
const files = new InstructionFiles();
const bytes = (text: string): Buffer => Buffer.from(text);

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "uriel-facts-")));
  folder = join(base, "project");
  mkdirSync(folder);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** False where the system does not let this account make links to files. */
function canLink(target: string, path: string, type: "file" | "junction"): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch {
    return false;
  }
}

describe("reading an instruction file", () => {
  it("gives its bytes, or says that there is none", async () => {
    writeFileSync(join(folder, "CLAUDE.md"), "\uFEFF# Rules\r\n");
    await expect(files.read(folder, "CLAUDE.md")).resolves.toEqual({
      state: "found",
      name: "CLAUDE.md",
      bytes: bytes("\uFEFF# Rules\r\n"),
    });
    await expect(files.read(folder, "AGENTS.md")).resolves.toEqual({ state: "missing" });
  });

  it("reads through a project folder that is itself a link", async () => {
    writeFileSync(join(folder, "CLAUDE.md"), "# Rules\n");
    const link = join(base, "link");
    if (!canLink(folder, link, "junction")) return;
    await expect(files.read(link, "CLAUDE.md")).resolves.toMatchObject({ state: "found" });
  });

  it("refuses a file that is a link, also one inside the project or to nothing", async (test) => {
    writeFileSync(join(base, "outside.md"), "secret\n");
    if (!canLink(join(base, "outside.md"), join(folder, "CLAUDE.md"), "file")) test.skip();
    canLink(join(folder, "nowhere.md"), join(folder, "AGENTS.md"), "file");
    for (const name of ["CLAUDE.md", "AGENTS.md"] as const) {
      await expect(files.read(folder, name)).resolves.toMatchObject({
        state: "refused",
        reason: expect.stringContaining("link") as string,
      });
    }
  });

  it("refuses a link to a folder", async () => {
    canLink(base, join(folder, "CLAUDE.md"), "junction");
    await expect(files.read(folder, "CLAUDE.md")).resolves.toMatchObject({
      state: "refused",
      reason: expect.stringContaining("link") as string,
    });
  });

  it("refuses a file with a second name elsewhere, a folder and a very large file", async () => {
    writeFileSync(join(base, "outside.md"), "shared\n");
    linkSync(join(base, "outside.md"), join(folder, "CLAUDE.md"));
    mkdirSync(join(folder, "AGENTS.md"));
    await expect(files.read(folder, "CLAUDE.md")).resolves.toMatchObject({
      state: "refused",
      reason: expect.stringContaining("link") as string,
    });
    await expect(files.read(folder, "AGENTS.md")).resolves.toMatchObject({ state: "refused" });

    rmSync(join(folder, "CLAUDE.md"));
    writeFileSync(join(folder, "CLAUDE.md"), "x".repeat(600 * 1024));
    await expect(files.read(folder, "CLAUDE.md")).resolves.toMatchObject({
      state: "refused",
      reason: expect.stringContaining("large") as string,
    });
  });

  it("says that a project folder is gone", async () => {
    await expect(files.read(join(base, "gone"), "CLAUDE.md")).rejects.toThrow(/was not found/);
  });
});

describe("replacing an instruction file", () => {
  it("writes the new bytes, keeps the mode and leaves nothing else behind", async () => {
    const path = join(folder, "CLAUDE.md");
    writeFileSync(path, "one\n");
    if (process.platform !== "win32") chmodSync(path, 0o640);
    const mode = statSync(path).mode;
    await expect(
      files.replace(folder, "CLAUDE.md", { before: bytes("one\n"), after: bytes("two\n") }),
    ).resolves.toBe(true);
    expect(readFileSync(path, "utf8")).toBe("two\n");
    expect(statSync(path).mode).toBe(mode);
    expect(readdirSync(folder)).toEqual(["CLAUDE.md"]);
  });

  it("makes a file that did not exist", async () => {
    await expect(
      files.replace(folder, "AGENTS.md", { before: null, after: bytes("one\n") }),
    ).resolves.toBe(true);
    expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toBe("one\n");
  });

  it.each([
    ["changed", bytes("one\n"), "other\n"],
    ["deleted", bytes("one\n"), null],
    ["made", null, "other\n"],
  ])("writes nothing when the file was %s meanwhile", async (_name, before, now) => {
    if (now !== null) writeFileSync(join(folder, "CLAUDE.md"), now);
    await expect(
      files.replace(folder, "CLAUDE.md", { before, after: bytes("two\n") }),
    ).resolves.toBe(false);
    expect(readdirSync(folder)).toEqual(now === null ? [] : ["CLAUDE.md"]);
    if (now !== null) expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe(now);
  });

  it("leaves a file alone that became a link", async () => {
    const outside = join(base, "outside.md");
    writeFileSync(outside, "one\n");
    linkSync(outside, join(folder, "CLAUDE.md"));
    await expect(
      files.replace(folder, "CLAUDE.md", { before: bytes("one\n"), after: bytes("two\n") }),
    ).rejects.toThrow(ConflictError);
    expect(readFileSync(outside, "utf8")).toBe("one\n");
  });

  it("does not replace a read-only file", async () => {
    const path = join(folder, "CLAUDE.md");
    writeFileSync(path, "one\n");
    chmodSync(path, 0o444);
    try {
      await expect(
        files.replace(folder, "CLAUDE.md", { before: bytes("one\n"), after: bytes("two\n") }),
      ).rejects.toThrow(/read-only/);
      expect(readFileSync(path, "utf8")).toBe("one\n");
      expect(readdirSync(folder)).toEqual(["CLAUDE.md"]);
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it.runIf(process.platform === "win32")("keeps the spelling of the name", async () => {
    writeFileSync(join(folder, "claude.md"), "one\n");
    await expect(files.read(folder, "CLAUDE.md")).resolves.toMatchObject({ name: "claude.md" });
    await files.replace(folder, "CLAUDE.md", { before: bytes("one\n"), after: bytes("two\n") });
    expect(readdirSync(folder)).toEqual(["claude.md"]);
  });
});
