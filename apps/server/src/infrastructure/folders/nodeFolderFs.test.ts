import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FolderService } from "@/domain/folders/folderService.js";

import { createNodeFolderFs } from "./nodeFolderFs.js";

describe("the real disk behind the folder picker", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chorus-folders-"));
    mkdirSync(join(root, "code", "알파", ".git"), { recursive: true });
    mkdirSync(join(root, "code", "베타", "안쪽"), { recursive: true });
    mkdirSync(join(root, "code", "node_modules", "알파-cache"), { recursive: true });
    mkdirSync(join(root, "문서", "메모", "알파 노트"), { recursive: true });
    mkdirSync(join(root, "Downloads"));
    writeFileSync(join(root, "code", "readme.txt"), "x");
    // A repository touched a moment ago against one untouched for years.
    const longAgo = new Date(Date.now() - 900 * 24 * 3_600_000);
    utimesSync(join(root, "code", "베타"), longAgo, longAgo);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function open() {
    const fs = createNodeFolderFs({ homeDir: root, env: {}, readRegistry: async () => null });
    // The real drives hold folders no test should depend on.
    const confined = { ...fs, drives: async (): Promise<string[]> => [] };
    const service = new FolderService({
      fs: confined,
      projectPaths: () => [join(root, "code", "알파")],
    });
    return { fs, service };
  }

  it("lists entries with their types and reports a missing path as null", async () => {
    const { fs } = open();
    const entries = await fs.readDir(join(root, "code"));
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry.isDirectory]));
    expect(byName).toEqual({ 알파: true, 베타: true, node_modules: true, "readme.txt": false });
    expect(await fs.stat(join(root, "nope"))).toBeNull();
    expect((await fs.stat(join(root, "code")))?.isDirectory).toBe(true);
    expect((await fs.stat(join(root, "code", "readme.txt")))?.isFile).toBe(true);
    await expect(fs.readDir(join(root, "nope"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports the drive that holds the temp folder", async () => {
    const fs = createNodeFolderFs({ homeDir: root, env: {}, readRegistry: async () => null });
    const drives = await fs.drives();
    const top = parse(root).root;
    if (process.platform === "win32") {
      expect(drives.map((drive) => drive.toLowerCase())).toContain(top.toLowerCase());
    } else {
      expect(drives).toEqual(["/"]);
    }
  });

  it("finds Downloads by name when the system names nothing", async () => {
    const { fs } = open();
    const known = await fs.knownFolders();
    expect(known.downloads).toBe(join(root, "Downloads"));
    expect(known.desktop).toBeNull();
  });

  it("answers at once from the usual places, then takes the registry's answer when it comes", async () => {
    const moved = join(root, "Elsewhere", "Desk");
    mkdirSync(moved, { recursive: true });
    let answer: (output: Buffer) => void = () => undefined;
    const registry = new Promise<Buffer>((resolve) => {
      answer = resolve;
    });
    const fs = createNodeFolderFs({
      platform: "win32",
      homeDir: root,
      env: {},
      readRegistry: () => registry,
    });

    // The registry has not answered, and the first call does not wait for it.
    expect((await fs.knownFolders()).desktop).toBeNull();

    answer(Buffer.from(`    Desktop    REG_SZ    ${moved}\r\n`));
    await vi.waitFor(async () => expect((await fs.knownFolders()).desktop).toBe(moved));
  });

  it("browses Unicode folder names and flags the repository and the project", async () => {
    const { service } = open();
    const result = await service.browse({ path: join(root, "code") });
    expect(result.entries.map((entry) => entry.name)).toEqual(["베타", "알파"]);
    expect(result.entries[0]).toMatchObject({ isGitRepo: false, isProject: false });
    expect(result.entries[1]).toMatchObject({ isGitRepo: true, isProject: true });
    expect(result.truncated).toBe(false);
  });

  it("completes a typed prefix and expands ~ to the home folder", async () => {
    const { service } = open();
    const result = await service.browse({ path: "~/code", prefix: "알" });
    expect(result.entries.map((entry) => entry.name)).toEqual(["알파"]);
    const home = await service.browse({ path: "~" });
    expect(home.entries.map((entry) => entry.name)).toEqual(["code", "Downloads", "문서"]);
  });

  it("lists the folder that holds a file when given the file", async () => {
    const { service } = open();
    const result = await service.browse({ path: join(root, "code", "readme.txt") });
    expect(result.path).toBe(join(root, "code"));
  });

  it("refuses a path that does not exist", async () => {
    const { service } = open();
    await expect(service.browse({ path: join(root, "nope") })).rejects.toThrow(/not found/i);
  });

  it("follows a junction to a folder", async () => {
    symlinkSync(join(root, "code", "베타"), join(root, "code", "바로가기"), "junction");
    const { service } = open();
    const result = await service.browse({ path: join(root, "code") });
    expect(result.entries.map((entry) => entry.name)).toContain("바로가기");
  });

  it("searches Unicode names, skips node_modules, and ranks the fresh repository first", async () => {
    const { service } = open();
    const result = await service.search({ query: "알파" }, "host");
    expect(result.partial).toBe(false);
    expect(result.hits.map((hit) => hit.path)).toEqual([
      join(root, "code", "알파"),
      join(root, "문서", "메모", "알파 노트"),
    ]);
    expect(result.hits[0]).toMatchObject({ isGitRepo: true, isProject: true, name: "알파" });
    expect(result.hits.map((hit) => hit.path.includes("node_modules"))).not.toContain(true);
  });

  it("rewards a folder changed recently over one untouched for years", async () => {
    mkdirSync(join(root, "code", "app-new"));
    mkdirSync(join(root, "code", "app-old"));
    const longAgo = new Date(Date.now() - 900 * 24 * 3_600_000);
    utimesSync(join(root, "code", "app-old"), longAgo, longAgo);
    const { service } = open();
    const result = await service.search({ query: "app" }, "host");
    expect(result.hits.map((hit) => hit.name)).toEqual(["app-new", "app-old"]);
  });
});
