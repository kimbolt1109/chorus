import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { linkedFoldersIn, linkedFoldersLine, linkedFoldersOf } from "./linkedFolders.js";

const printing = (stdout: string) =>
  ({ run: async () => ({ code: 0, stdout, stderr: "" }) }) as unknown as ToolRunner;

describe("the linked folders of a checkpoint", () => {
  afterEach(removeTempDirs);

  it("are read back from its message as they were, whatever their names hold", async () => {
    const folders = ["data", '내 자료/a "b"', "x\\y"];
    const commit = `tree 1\n\nbefore the check\n\n${linkedFoldersLine(folders)}\n`;

    expect(await linkedFoldersOf(printing(commit), "/repo", "run-1")).toEqual(folders);
    const none = `tree 1\n\nbefore\n\n${linkedFoldersLine([])}\n`;
    expect(await linkedFoldersOf(printing(none), "/repo", "run-1")).toEqual([]);
  });

  it("are not known for one whose message does not say", async () => {
    expect(await linkedFoldersOf(printing("tree 1\n\nbefore\n"), "/repo", "run-1")).toBeNull();
  });

  it.runIf(process.platform === "win32")("are those of its tree that are junctions", async () => {
    const root = createTempDir();
    mkdirSync(join(root, "plain"));
    symlinkSync(createTempDir(), join(root, "plain/linked"), "junction");
    const tree = "plain\0plain/linked\0plain/linked/deep\0gone\0";

    expect(await linkedFoldersIn(printing(tree), root, "tree")).toEqual(["plain/linked"]);
  });
});
