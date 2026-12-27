import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";
import { createRepo, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";

import { isCheckCutOff, runAndRestore, undoInterruptedCheck } from "./checkRestore.js";

function setUp(changed: string[], copyFails = false, headAtCheck = true) {
  const steps: string[] = [];
  const notes: string[] = [];
  const git = {
    createCheckpoint: vi.fn(async (_cwd: string, name: string) => {
      if (copyFails && name.includes("/replaced-")) throw new Error("disk full");
      steps.push(name.includes("/replaced-") ? "copy" : "before");
      return "0123456789abcdef";
    }),
    diff: vi.fn(async () => ({ files: changed.map((path) => ({ path })) })),
    restoreCheckpoint: vi.fn(async () => void steps.push("restore")),
    deleteCheckpoints: vi.fn(async () => []),
    isAncestor: vi.fn(async () => headAtCheck),
  } as unknown as WorkspaceGit;
  const logger = { warn: vi.fn() } as unknown as Logger;
  const run = () =>
    runAndRestore(git, {
      cwd: "/task",
      scope: "team/run/task",
      work: async () => "passed",
      onReplaced: (note) => void notes.push(note),
      logger,
    });
  const undo = () =>
    undoInterruptedCheck(git, {
      cwd: "/task",
      scope: "team/run/task",
      onReplaced: (note) => void notes.push(note),
    });
  return { run, undo, steps, notes, logger, git };
}

describe("running a check and putting the files back", () => {
  afterEach(removeTempDirs);

  it("keeps no copy when the check changed nothing", async () => {
    const { run, steps, notes } = setUp([]);

    await expect(run()).resolves.toBe("passed");
    expect(steps).toEqual(["before", "restore"]);
    expect(notes).toEqual([]);
  });

  it("copies what it is about to put back, and says which files", async () => {
    const { run, steps, notes } = setUp(["a.log", "b.log"]);

    await run();
    expect(steps).toEqual(["before", "copy", "restore"]);
    expect(notes[0]).toContain("a.log, b.log");
    expect(notes[0]).toContain("commit 0123456789ab");
  });

  it("copies files that are ignored by now too, before it puts them back", async () => {
    const repo = createRepo();
    repo.write("settings.local", "before the check\n");
    const git = createWorkspaceForTests();
    const notes: string[] = [];
    await runAndRestore(git, {
      cwd: repo.dir,
      scope: "team/run/task",
      work: async () => {
        repo.write("notes.txt", "written while the check ran\n");
        repo.write("settings.local", "edited while the check ran\n");
        repo.write(".gitignore", "notes.txt\nsettings.local\n");
      },
      onReplaced: (note) => void notes.push(note),
      logger: { warn: vi.fn() } as unknown as Logger,
    });

    expect(repo.exists("notes.txt")).toBe(false);
    const copy = /commit (\w+)/.exec(notes[0] ?? "")?.[1] ?? "";
    expect(repo.git("show", `${copy}:notes.txt`)).toBe("written while the check ran");
    expect(repo.read("settings.local")).toBe("before the check\n");
    expect(repo.git("show", `${copy}:settings.local`)).toBe("edited while the check ran");
  }, 60_000);

  it("removes nothing when the copy cannot be made", async () => {
    const { run, steps, logger } = setUp(["a.log"], true);

    await expect(run()).resolves.toBe("passed");
    expect(steps).toEqual(["before"]);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe("undoing a check that was cut off", () => {
  afterEach(removeTempDirs);

  // Real git commands, one after the other, which take longer than usual on a busy machine.
  it("is needed only while the check's checkpoint is there", async () => {
    const repo = createRepo();
    const git = createWorkspaceForTests();
    const logger = { warn: vi.fn() } as unknown as Logger;
    const scope = "team/run/task";
    const isCutOff = () => isCheckCutOff(git, repo.dir, scope);
    expect(await isCutOff()).toBe(false);

    const work = async () => expect(await isCutOff()).toBe(true);
    await runAndRestore(git, { cwd: repo.dir, scope, work, onReplaced: vi.fn(), logger });

    expect(await isCutOff()).toBe(false);
  }, 60_000);

  it("copies what the check left, puts the files back and drops the checkpoint", async () => {
    const { undo, steps, notes, git } = setUp(["coverage.out"]);

    await undo();

    expect(steps).toEqual(["copy", "restore"]);
    expect(notes).toEqual([expect.stringContaining("coverage.out")]);
    expect(git.deleteCheckpoints).toHaveBeenCalledWith("/task", "team/run/task/check");
  });

  it("leaves the files alone when no check was cut off, or work was committed since", async () => {
    const { undo, steps, notes, git } = setUp(["alpha.txt"], false, false);

    await undo();

    expect(git.isAncestor).toHaveBeenCalledWith("/task", "HEAD", "team/run/task/check");
    expect(steps).toEqual([]);
    expect(notes).toEqual([]);
  });
});
