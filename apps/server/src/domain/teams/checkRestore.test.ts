import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";

import { runAndRestore } from "./checkRestore.js";

function setUp(changed: string[], copyFails = false) {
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
    deleteCheckpoints: vi.fn(async () => 1),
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
  return { run, steps, notes, logger };
}

describe("running a check and putting the files back", () => {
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

  it("removes nothing when the copy cannot be made", async () => {
    const { run, steps, logger } = setUp(["a.log"], true);

    await expect(run()).resolves.toBe("passed");
    expect(steps).toEqual(["before"]);
    expect(logger.warn).toHaveBeenCalled();
  });
});
