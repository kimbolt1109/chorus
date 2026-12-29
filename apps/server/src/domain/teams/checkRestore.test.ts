import { rmSync, symlinkSync } from "node:fs";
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

import { readAgentSettings } from "./agentSettings.js";
import { isCheckCutOff, runAndRestore, undoInterruptedCheck } from "./checkRestore.js";
import { LeftByChecks } from "./leftByChecks.js";

/** No turn is waiting. */
const restores = { run: (_folder: string, restore: () => Promise<void>) => restore() };

function setUp(changed: string[], copyFails = false, headAtCheck = true) {
  const steps: string[] = [];
  const notes: string[] = [];
  const left = new LeftByChecks();
  const cwd = createTempDir();
  const stop = new AbortController();
  const waited: number[] = [];
  const sleep = vi.fn(async (ms: number): Promise<void> => {
    waited.push(ms);
  });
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
      cwd,
      scope: "team/run/task",
      work: async () => "passed",
      onReplaced: (note) => void notes.push(note),
      given: new Map(),
      restores,
      left,
      sleep,
      signal: stop.signal,
      logger,
    });
  const undo = () =>
    undoInterruptedCheck(git, {
      cwd: "/task",
      scope: "team/run/task",
      onReplaced: (note) => void notes.push(note),
      given: new Map(),
      restores,
    });
  return { run, undo, cwd, steps, notes, logger, git, left, stop, waited, sleep };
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
      given: new Map(),
      restores,
      left: new LeftByChecks(),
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
          given: new Map(),
          restores,
          left: new LeftByChecks(),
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
      expect(repo.read("newer/mine.txt")).toBe("the owner's\n");
      expect(repo.exists("coverage.out")).toBe(false);
      expect(notes).toEqual([
        expect.stringMatching(
          /^files changed while the check ran \(coverage\.out\) and were put back\. Left as they are now, because a link leads to another folder there: newer, older\/result\.txt\. A copy is in commit \w{12}$/,
        ),
        expect.stringMatching(
          /^files changed while the check ran\. Left as they are now, because a link leads to another folder there: older\/more\.txt\. A copy is in commit \w{12}$/,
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

describe("files that cannot be put back after a check", () => {
  afterEach(removeTempDirs);

  const full = new Error("No space left on device");

  it("are tried again until they can, and told of once", async () => {
    const { run, cwd, notes, left, waited, git } = setUp(["a.log"]);
    vi.mocked(git.restoreCheckpoint).mockRejectedValueOnce(full).mockRejectedValueOnce(full);

    await run();

    expect(waited).toEqual([1_000, 2_000]);
    expect(git.restoreCheckpoint).toHaveBeenCalledTimes(3);
    expect(notes).toEqual([expect.stringContaining("a.log")]);
    await expect(left.settle(cwd)).resolves.toBeUndefined();
    expect(git.restoreCheckpoint).toHaveBeenCalledTimes(3);
  });

  it("hold the folder back after two minutes, until they are put back after all", async () => {
    const { run, cwd, steps, left, waited, git } = setUp([]);
    vi.mocked(git.deleteCheckpoints).mockRejectedValue(full);

    await expect(run()).resolves.toBe("passed");

    expect(waited.reduce((sum, ms) => sum + ms)).toBe(120_000);
    await expect(left.settle(cwd)).rejects.toThrow(`${cwd} could not be put back (No space`);

    vi.mocked(git.deleteCheckpoints).mockResolvedValue([]);
    steps.length = 0;
    await left.settle(cwd);
    expect(steps).toEqual(["restore"]);
  });

  it("are not waited for once the run is stopped", async () => {
    const { run, git, sleep, stop } = setUp([]);
    vi.mocked(git.restoreCheckpoint).mockRejectedValue(full);
    sleep.mockImplementation(async () => stop.abort());

    await run();

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(git.restoreCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("are not waited for when the whole folder was deleted during the check", async () => {
    const repo = createRepo();
    const cwd = join(createTempDir(), "task");
    const git = createWorkspaceForTests();
    await git.createWorktree(repo.dir, { path: cwd, branch: "task", baseRef: "HEAD" });
    const left = new LeftByChecks();
    const sleep = vi.fn(async () => undefined);

    await runAndRestore(git, {
      cwd,
      scope: "team/run/task",
      work: async () => rmSync(cwd, { recursive: true, force: true }),
      onReplaced: vi.fn(),
      given: new Map(),
      restores,
      left,
      sleep,
      logger: { warn: vi.fn() } as unknown as Logger,
    });

    expect(sleep).toHaveBeenCalledTimes(1);
    await expect(left.settle(cwd)).resolves.toBeUndefined();
  }, 60_000);

  it.each([
    { how: "go later on, and the project's own settings are back", commits: false },
    { how: "stay once somebody has committed in the folder", commits: true },
  ])(
    "$how",
    async ({ commits }) => {
      const repo = createRepo();
      repo.write(".gitignore", ".env\n");
      repo.commit("ignore");
      repo.write(".env", "FROM=hook\n");
      const git = createWorkspaceForTests();
      const given = await readAgentSettings(git, repo.dir, "HEAD", { envFile: true });
      const left = new LeftByChecks();
      const { restoreCheckpoint } = git;
      git.restoreCheckpoint = () => Promise.reject(full);
      await runAndRestore(git, {
        cwd: repo.dir,
        scope: "team/run/task",
        work: async () => {
          repo.write(".env", "FROM=check\n");
          repo.write("built.out", "1\n");
        },
        onReplaced: vi.fn(),
        given,
        restores,
        left,
        sleep: async () => undefined,
        logger: { warn: vi.fn() } as unknown as Logger,
      });
      if (commits) repo.commit("newer work");

      git.restoreCheckpoint = restoreCheckpoint;
      await left.settle(repo.dir);

      expect(repo.read(".env")).toBe(commits ? "FROM=check\n" : "FROM=hook\n");
      expect(repo.exists("built.out")).toBe(commits);
    },
    60_000,
  );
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
    await runAndRestore(git, {
      cwd: repo.dir,
      scope,
      work,
      onReplaced: vi.fn(),
      given: new Map(),
      restores,
      left: new LeftByChecks(),
      logger,
    });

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
  const check = (
    repo: TempRepo,
    work: () => Promise<void>,
    given: ReadonlyMap<string, string> = new Map(),
  ) =>
    runAndRestore(git, {
      cwd: repo.dir,
      scope: SCOPE,
      work,
      onReplaced: vi.fn(),
      given,
      restores,
      left: new LeftByChecks(),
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
    ["rewrites", (repo: TempRepo) => repo.write(".env", "FROM=check\n")],
    ["deletes", (repo: TempRepo) => repo.remove(".env")],
  ])(
    "are as the project gave them after a check that %s them",
    async (_, touch) => {
      const repo = folder({ ".env": "FROM=hook\n" });
      const given = await readAgentSettings(git, repo.dir, "HEAD", { envFile: true });

      await check(
        repo,
        async () => {
          touch(repo);
          repo.write(SETTINGS, "{}\n");
        },
        given,
      );

      expect(repo.read(".env")).toBe("FROM=hook\n");
      expect(repo.exists(SETTINGS)).toBe(false);
    },
    60_000,
  );

  it("that the project gave stay after a cut-off check, and those the check made go", async () => {
    const repo = folder({ ".env": "FROM=hook\n" });
    const given = await readAgentSettings(git, repo.dir, "HEAD", { envFile: true });
    let cutOff = (): void => undefined;
    const running = check(
      repo,
      () => {
        repo.write(SETTINGS, "{}\n");
        return new Promise<void>((resolve) => (cutOff = resolve));
      },
      given,
    );
    await vi.waitFor(() => expect(repo.exists(SETTINGS)).toBe(true), 20_000);

    await undoInterruptedCheck(git, {
      cwd: repo.dir,
      scope: SCOPE,
      onReplaced: vi.fn(),
      given,
      restores,
    });

    expect(repo.read(".env")).toBe("FROM=hook\n");
    expect(repo.exists(SETTINGS)).toBe(false);
    cutOff();
    await running;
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
        given: new Map(),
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
