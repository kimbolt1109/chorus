import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

describe("deleteFiles", () => {
  it("deletes ignored files named from the root, and the folders that leaves empty", async () => {
    const repo = createRepo();
    repo.write(".gitignore", ".env\n.claude/\n");
    repo.write(".env", "A=1\n");
    repo.write(".claude/settings.local.json", "{}\n");
    repo.write("src/app.ts", "1\n");

    const paths = [".env", ".claude/settings.local.json", "gone.txt"];
    await git.deleteFiles(join(repo.dir, "src"), paths);

    expect(repo.exists(".env")).toBe(false);
    expect(repo.exists(".claude")).toBe(false);
    expect(repo.read("src/app.ts")).toBe("1\n");
  });

  it("never deletes what a link leads to, which git names as if it were in the folder", async () => {
    const repo = createRepo();
    const owners = repoAt(createTempDir("chorus owner "));
    owners.write("settings.json", "{}\n");
    symlinkSync(owners.dir, join(repo.dir, ".claude"), "junction");

    await git.deleteFiles(repo.dir, [".claude/settings.json"]);

    expect(owners.read("settings.json")).toBe("{}\n");
    expect(repo.exists(".claude/settings.json")).toBe(true);
  });

  it("says which ones it could not delete, after it has tried them all", async () => {
    const repo = createRepo();
    mkdirSync(join(repo.dir, "folder"));
    repo.write("b.txt", "1\n");

    await expect(git.deleteFiles(repo.dir, ["folder", "b.txt"])).rejects.toThrow(
      "Could not delete folder",
    );
    expect(repo.exists("b.txt")).toBe(false);
  });
});
