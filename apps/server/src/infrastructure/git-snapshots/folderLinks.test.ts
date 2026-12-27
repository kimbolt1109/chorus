import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { FolderLinks, isLink, removeLinks } from "./folderLinks.js";

describe("links to folders in a working tree", () => {
  afterEach(removeTempDirs);

  function treeWith(...links: string[]) {
    const [root, elsewhere] = [createTempDir(), createTempDir()];
    writeFileSync(join(elsewhere, "mine.txt"), "text");
    mkdirSync(join(root, "real", "deep"), { recursive: true });
    writeFileSync(join(root, "real", "a.txt"), "text");
    for (const link of links) {
      mkdirSync(dirname(join(root, link)), { recursive: true });
      symlinkSync(elsewhere, join(root, link), "junction");
    }
    return { root, elsewhere };
  }

  it("are found above a path, the outermost first, but not at the path itself", async () => {
    const links = new FolderLinks(treeWith("real/link").root);
    expect(await links.above("real/link/x/mine.txt")).toBe("real/link");
    expect(await links.above("real/link")).toBeNull();
    expect(await links.above("real/deep/new.txt")).toBeNull();
    expect(await links.above("not/there.txt")).toBeNull();
  });

  it("are found at a path and in the folder there, without going through one", async () => {
    const links = new FolderLinks(treeWith("link", "real/link", "real/deep/link").root);
    expect(await links.at("link")).toEqual(["link"]);
    expect((await links.at("real")).sort()).toEqual(["real/deep/link", "real/link"]);
    expect(await links.at("real/a.txt")).toEqual([]);
    expect(await links.at("gone")).toEqual([]);
  });

  it("are removed without what they lead to, and other things stay", async () => {
    const { root, elsewhere } = treeWith("link");
    const removed = await removeLinks(root, ["link", "real", "gone"]);
    expect(removed.map(({ path }) => path)).toEqual(["link"]);
    expect(await isLink(join(root, "link"))).toBe(false);
    expect(readdirSync(root)).toEqual(["real"]);
    expect(readdirSync(elsewhere)).toEqual(["mine.txt"]);
  });
});
