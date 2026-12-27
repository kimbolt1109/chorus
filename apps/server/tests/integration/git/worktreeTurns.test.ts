import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunResult, ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { withWorktreeTurns } from "@/infrastructure/git/worktreeTurns.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 120_000 });

afterEach(removeTempDirs);

const DONE: RunResult = { stdout: "", stderr: "", code: 0 };

/** git whose commands last until the test ends them, in repositories named by their folder. */
function slowGit() {
  const started: string[] = [];
  const ends = new Map<string, (error?: Error) => void>();
  const runner: ToolRunner = {
    tool: "git",
    resolve: () => "git",
    run: async (args, { cwd }) => {
      if (args[0] === "rev-parse") return { ...DONE, stdout: `${cwd.split("+")[0]}/.git\n` };
      const name = args.slice(1).join(" ");
      started.push(name);
      return new Promise((resolve, reject) => {
        ends.set(name, (error) => (error === undefined ? resolve(DONE) : reject(error)));
      });
    },
  };
  const git = withWorktreeTurns(runner);
  const run = (cwd: string, ...args: string[]) => git.run(["worktree", ...args], { cwd });
  const end = (name: string, error?: Error) => ends.get(name)!(error);
  return { run, started, end };
}

/** What git writes about a new worktree; `commondir` is what the others read of it. */
function record(folder: string, commondir: string): void {
  const admin = join(folder, "..", "records", "one");
  mkdirSync(admin, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, ".git"), `gitdir: ${admin}\n`);
  writeFileSync(join(admin, "commondir"), commondir);
}

const soon = () => setTimeout(80);

describe("commands that change the worktrees of one repository", () => {
  it("wait for an add until its record is whole, and not until its files are there", async () => {
    const { run, started, end } = slowGit();
    const folder = join(createTempDir(), "one");
    const first = run("C:/repo", "add", "--", folder, "main");
    const second = run("C:/repo", "add", "--", "two", "main");
    await soon();
    record(folder, "");
    await soon();
    expect(started).toEqual([`add -- ${folder} main`]);

    record(folder, "../..\n");
    await vi.waitFor(() => expect(started).toHaveLength(2));

    end("add -- two main");
    end(`add -- ${folder} main`);
    await expect(Promise.all([first, second])).resolves.toEqual([DONE, DONE]);
  });

  it("wait for a removal to end, also when it fails", async () => {
    const { run, started, end } = slowGit();
    const removal = expect(run("C:/repo", "remove", "--", "one")).rejects.toThrow("locked");
    const lock = run("C:/repo", "lock", "--", "two");
    await soon();
    expect(started).toEqual(["remove -- one"]);

    end("remove -- one", new Error("locked"));
    await removal;
    await vi.waitFor(() => expect(started).toHaveLength(2));
    end("lock -- two");
    await lock;
  });

  it("share their turns with those asked for in another worktree, but not in another repository", async () => {
    const { run, started } = slowGit();
    void run("C:/repo", "remove", "--", "one");
    void run("C:/repo+linked", "remove", "--", "two");
    void run("C:/other", "remove", "--", "three");
    await soon();
    expect(started.toSorted()).toEqual(["remove -- one", "remove -- three"]);
  });
});

describe("a list of worktrees", () => {
  function failing(times: number) {
    const run = vi.fn(async (): Promise<RunResult> => {
      if (run.mock.calls.length <= times) throw new Error("failed to read commondir");
      return DONE;
    });
    const git = withWorktreeTurns({ tool: "git", resolve: () => "git", run });
    return { run, list: () => git.run(["worktree", "list"], { cwd: "C:/repo" }) };
  }

  it("is read again when it met a record that git was writing", async () => {
    const { run, list } = failing(2);
    await expect(list()).resolves.toEqual(DONE);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("fails when it never can be read", async () => {
    const { run, list } = failing(9);
    await expect(list()).rejects.toThrow("failed to read commondir");
    expect(run).toHaveBeenCalledTimes(3);
  });
});

it("makes, lists and removes several worktrees at the same moment", async () => {
  const repo = createRepo();
  const git = createWorkspaceForTests();
  const parent = createTempDir("chorus worktrees ");
  const paths = (round: number) => [1, 2, 3, 4, 5, 6].map((n) => join(parent, `${round}-${n}`));
  const add = (path: string, n: number, round: number) =>
    git.createWorktree(repo.dir, { path, branch: `task/${round}-${n}`, baseRef: "main" });

  await Promise.all(paths(0).map((path, n) => add(path, n, 0)));
  for (let round = 1; round <= 8; round += 1) {
    await Promise.all([
      ...paths(round).map((path, n) => add(path, n, round)),
      ...paths(round - 1).map((path) => git.removeWorktree(repo.dir, path)),
      ...paths(round).map(() => git.listWorktrees(repo.dir)),
    ]);
  }

  const listed = await git.listWorktrees(repo.dir);
  expect(listed.map(({ path }) => path).toSorted()).toEqual([repo.dir, ...paths(8)].toSorted());
  expect(listed.filter(({ locked }) => locked === true)).toEqual([]);
});
