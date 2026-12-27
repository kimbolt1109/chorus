import { symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

import { isCheckCutOff, runAndRestore, undoInterruptedCheck } from "./checkRestore.js";

/** No turn is waiting. */
const restores = { run: (_folder: string, restore: () => Promise<void>) => restore() };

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
    restoreCheckpoint: vi.fn(async () => {
      steps.push("restore");
      return { left: [], unlinked: [] };
    }),
    deleteCheckpoints: vi.fn(async () => []),
    isAncestor: vi.fn(async (_cwd: string, commit: string) => {
      return headAtCheck && !commit.endsWith("/check-settings");
    }),
    snapshot: vi.fn(async () => "tree"),
    changedOnDisk: vi.fn(async () => []),
  } as unknown as WorkspaceGit;
  const logger = { warn: vi.fn() } as unknown as Logger;
  const run = () =>
    runAndRestore(git, {
      cwd: "/task",
      scope: "team/run/task",
      work: async () => "passed",
      onReplaced: (note) => void notes.push(note),
      restores,
      logger,
    });
  const undo = () =>
    undoInterruptedCheck(git, {
      cwd: "/task",
      scope: "team/run/task",
      onReplaced: (note) => void notes.push(note),
      restores,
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
      restores,
      logger: { warn: vi.fn() } as unknown as Logger,
    });

    expect(repo.exists("notes.txt")).toBe(false);
    const copy = /commit (\w+)/.exec(notes[0] ?? "")?.[1] ?? "";
    expect(repo.git("show", `${copy}:notes.txt`)).toBe("written while the check ran");
    expect(repo.read("settings.local")).toBe("before the check\n");
    expect(repo.git("show", `${copy}:settings.local`)).toBe("edited while the check ran");
  }, 60_000);

  it.runIf(process.platform === "win32")(
    "never changes what lies behind a link, and says so",
    async () => {
      const repo = createRepo();
      const [older, newer] = [repoAt(createTempDir()), repoAt(createTempDir())];
      for (const owners of [older, newer]) owners.write("mine.txt", "the owner's\n");
      symlinkSync(older.dir, join(repo.dir, "older"), "junction");
      const git = createWorkspaceForTests();
      const notes: string[] = [];
      const check = (work: () => void) =>
        runAndRestore(git, {
          cwd: repo.dir,
          scope: "team/run/task",
          work: async () => work(),
          onReplaced: (note) => void notes.push(note),
          restores,
          logger: { warn: vi.fn() } as unknown as Logger,
        });

      await check(() => {
        symlinkSync(newer.dir, join(repo.dir, "newer"), "junction");
        repo.write("older/result.txt", "by the check\n");
        repo.write("coverage.out", "1\n");
      });
      await check(() => repo.write("older/more.txt", "by the check\n"));

      expect(newer.read("mine.txt")).toBe("the owner's\n");
      expect(older.read("mine.txt")).toBe("the owner's\n");
      expect(older.read("result.txt")).toBe("by the check\n");
      expect(repo.exists("newer")).toBe(false);
      expect(repo.exists("coverage.out")).toBe(false);
      expect(notes).toEqual([
        expect.stringMatching(
          /^files changed while the check ran \(coverage\.out, newer\/mine\.txt\) and were put back\. Links made since then were taken away, but nothing was changed where they led: newer \(to .+\)\. Left as they are now, because they lie behind a link to another folder: older\/result\.txt\. A copy is in commit \w{12}$/,
        ),
        expect.stringMatching(
          /^files changed while the check ran\. Left as they are now, because they lie behind a link to another folder: older\/more\.txt\. A copy is in commit \w{12}$/,
        ),
      ]);
    },
    60_000,
  );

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
    await runAndRestore(git, { cwd: repo.dir, scope, work, onReplaced: vi.fn(), restores, logger });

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

describe("agent settings that git ignores", () => {
  afterEach(removeTempDirs);

  const SETTINGS = ".claude/settings.local.json";
  const SCOPE = "team/run/task";

  /** A folder in which git ignores the settings files, with those of `before` in it. */
  function folder(before: Record<string, string> = {}) {
    const repo = createRepo();
    repo.write(".gitignore", `.env\n${SETTINGS}\nnode_modules/\n`);
    repo.commit("ignore");
    for (const [file, text] of Object.entries(before)) repo.write(file, text);
    return repo;
  }
  const git = createWorkspaceForTests();
  const logger = { warn: vi.fn() } as unknown as Logger;
  const check = (repo: TempRepo, work: () => Promise<void>) =>
    runAndRestore(git, {
      cwd: repo.dir,
      scope: SCOPE,
      work,
      onReplaced: vi.fn(),
      restores,
      logger,
    });
  const setUpAndTest = (repo: TempRepo) => {
    repo.write(".env", "FROM=check\n");
    repo.write(SETTINGS, "{}\n");
    repo.write("node_modules/tool/index.js", "1\n");
  };

  it("go again when the check made them, and what else it made and git ignores stays", async () => {
    const repo = folder();

    await check(repo, async () => setUpAndTest(repo));

    expect(repo.exists(".env")).toBe(false);
    expect(repo.exists(".claude")).toBe(false);
    expect(repo.exists("node_modules/tool/index.js")).toBe(true);
  }, 60_000);

  it("stay when they were there before the check, for whoever looks at the folder next", async () => {
    const repo = folder({ ".env": "FROM=worker\n" });

    await check(repo, async () => setUpAndTest(repo));

    expect(repo.exists(".env")).toBe(true);
    expect(repo.exists(SETTINGS)).toBe(false);
  }, 60_000);

  it.each([
    ["go when a check that was cut off made them", {}, false],
    ["stay after a cut-off check when some were there before it", { ".env": "A=1\n" }, true],
  ])(
    "%s",
    async (_, before, areThere) => {
      const repo = folder(before);
      let cutOff = (): void => undefined;
      const running = check(repo, async () => {
        setUpAndTest(repo);
        await new Promise<void>((resolve) => (cutOff = resolve));
      });
      await vi.waitFor(() => expect(repo.exists("node_modules/tool/index.js")).toBe(true), 20_000);

      await undoInterruptedCheck(git, {
        cwd: repo.dir,
        scope: SCOPE,
        onReplaced: vi.fn(),
        restores,
      });

      expect(repo.exists(".env")).toBe(areThere);
      expect(repo.exists(SETTINGS)).toBe(areThere);
      expect(repo.git("for-each-ref", "refs/chorus")).toBe("");
      cutOff();
      await running;
    },
    60_000,
  );
});
