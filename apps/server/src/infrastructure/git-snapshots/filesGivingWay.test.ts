import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { filesGivingWay } from "./filesGivingWay.js";

describe("the files that give way when others are written", () => {
  afterEach(removeTempDirs);

  function folderWith(...files: string[]): string {
    const root = createTempDir();
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "text");
    }
    return root;
  }

  it("are those at the path, in its place as a folder, and where its folder is due", async () => {
    const root = folderWith("same.txt", "was-file/a.txt", "was-file/deep/b.txt", "was-folder");
    const written = ["same.txt", "was-file", "was-folder/x.txt", "was-folder/y.txt", "new/z.txt"];
    expect((await filesGivingWay(root, written)).sort()).toEqual([
      "same.txt",
      "was-file/a.txt",
      "was-file/deep/b.txt",
      "was-folder",
    ]);
  });

  it("are not those behind a link", async () => {
    const root = folderWith("real/a.txt");
    symlinkSync(join(root, "real"), join(root, "link"), "junction");
    expect(await filesGivingWay(root, ["link/a.txt", "link"])).toEqual([]);
  });

  it("cannot be told when they are a repository", async () => {
    const root = folderWith("tool/sub/.git", "tool/sub/main.rs");
    await expect(filesGivingWay(root, ["tool"])).rejects.toThrow(
      "The git repository in tool/sub would be deleted",
    );
  });
});
