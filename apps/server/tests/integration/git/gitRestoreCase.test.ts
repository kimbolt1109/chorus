import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRepo,
  createWorkspaceForTests,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

/** A repository configured as on Windows and macOS, where `notes.md` and `NOTES.md` are one file. */
function caseInsensitiveRepo(): TempRepo {
  const repo = createRepo();
  repo.git("config", "core.ignorecase", "true");
  return repo;
}

function namesOnDisk(repo: TempRepo, folder = ""): string[] {
  return readdirSync(join(repo.dir, folder))
    .filter((name) => name !== ".git")
    .sort();
}

function renameOnDisk(repo: TempRepo, from: string, to: string): void {
  renameSync(join(repo.dir, from), join(repo.dir, to));
}

describe("restoreCheckpoint when a file was renamed only by case", () => {
  it("brings back an untracked file the run renamed", async () => {
    const repo = caseInsensitiveRepo();
    repo.write("notes.md", "notes at checkpoint\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    renameOnDisk(repo, "notes.md", "NOTES.md");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(namesOnDisk(repo)).toEqual(["README.md", "notes.md"]);
    expect(repo.read("notes.md")).toBe("notes at checkpoint\n");
  });

  it("brings back the file with the checkpoint's content when the run also edited it", async () => {
    const repo = caseInsensitiveRepo();
    repo.write("notes.md", "notes at checkpoint\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    renameOnDisk(repo, "notes.md", "NOTES.md");
    repo.write("NOTES.md", "notes edited by agent\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(namesOnDisk(repo)).toEqual(["README.md", "notes.md"]);
    expect(repo.read("notes.md")).toBe("notes at checkpoint\n");
  });

  it("brings back a file in a folder the run renamed only by case", async () => {
    const repo = caseInsensitiveRepo();
    repo.write("docs/guide.md", "guide\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    renameOnDisk(repo, "docs", "Docs");
    renameOnDisk(repo, "Docs/guide.md", "Docs/GUIDE.md");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("docs/guide.md")).toBe("guide\n");
    expect(namesOnDisk(repo, "docs")).toEqual(["guide.md"]);
  });

  it("brings back a committed file when the run committed the case change", async () => {
    const repo = caseInsensitiveRepo();
    repo.write("notes.md", "notes\n");
    repo.commit("add notes");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.git("mv", "notes.md", "tmp-notes.md");
    repo.git("mv", "tmp-notes.md", "NOTES.md");
    repo.commit("rename notes");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(namesOnDisk(repo)).toEqual(["README.md", "notes.md"]);
    expect(repo.read("notes.md")).toBe("notes\n");
  });

  it("still removes a file the run created whose name matches none of the checkpoint's files", async () => {
    const repo = caseInsensitiveRepo();
    repo.write("kept.txt", "kept\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("Other.TXT", "created\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(namesOnDisk(repo)).toEqual(["README.md", "kept.txt"]);
  });
});
