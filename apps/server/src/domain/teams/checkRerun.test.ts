import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger } from "@/lib/logger.js";
import { aProject, aTeamRun } from "@tests/support/entities.js";

import { IntegrationCheck } from "./integrationCheck.js";
import { TeamChecks } from "./teamChecks.js";
import type { CheckRunResult } from "./teamPorts.js";

const MINUTE = 60_000;
const COMMAND = "pnpm test";
type Outcome = Partial<CheckRunResult> & { passed: boolean };

const red = (tail = "FAIL: a clashes", rest: Partial<CheckRunResult> = {}): Outcome => ({
  passed: false,
  durationMs: MINUTE,
  tail,
  ...rest,
});
const green = (rest: Partial<CheckRunResult> = {}): Outcome => ({
  passed: true,
  durationMs: MINUTE,
  tail: "all passed",
  ...rest,
});

/** Runs of the check, each ending as the script says; it fails when the script is over. */
function scripted(outcomes: Outcome[]) {
  const run = vi.fn(async (_cwd: string, command: string): Promise<CheckRunResult> => {
    const outcome = outcomes.shift();
    if (outcome === undefined) throw new Error("the check ran more often than expected");
    return { command, exitCode: outcome.passed ? 0 : 1, tail: "", ...outcome };
  });
  return { run, left: outcomes };
}

function setUp(outcomes: Outcome[], options: { base?: boolean | null } = {}) {
  const state = { tree: "tree-0" };
  const git = {
    snapshot: async () => state.tree,
    headCommit: async () => `commit of ${state.tree}`,
    createCheckpoint: async () => "checkpoint",
    changedOnDisk: async () => [],
    restoreCheckpoint: async () => ({ left: [], unlinked: [] }),
    deleteCheckpoints: async () => [],
    diff: async () => ({ baseRef: null, files: [] }),
  } as unknown as WorkspaceGit;
  const { run, left } = scripted(outcomes);
  const notices: string[] = [];
  const check = new IntegrationCheck({
    git,
    checkRunner: { run },
    folderSettings: { given: () => new Map() },
    restores: { run: (_folder, restore) => restore() },
    logger: getLogger("test"),
    onNotice: (_runId, text) => notices.push(text),
  });
  const { base = true } = options;
  const compareWithBase = vi.fn(async () =>
    base === null
      ? null
      : { base: { command: COMMAND, passed: base, tail: "", commit: "c" }, sameFailure: false },
  );
  const controller = new AbortController();
  let merges = 0;
  const merge = () =>
    check.checkMerge(
      {
        run: aTeamRun({ id: "run" }),
        project: aProject(),
        taskId: `t${(merges += 1)}`,
        cwd: "folder",
        command: COMMAND,
        checks: { compareWithBase },
        signal: controller.signal,
      },
      async () => {
        state.tree = `tree-${merges}`;
        return { ok: true };
      },
    );
  const final = () => check.runFinal({ runId: "run", cwd: "folder", command: COMMAND });
  return { run, left, notices, merge, final, compareWithBase, controller };
}

describe("a check that fails after a merge", () => {
  it("blames nobody when a second run on the same files passes, and says it was unsteady", async () => {
    const { merge, final, notices, compareWithBase, run } = setUp([
      red("FAIL: port taken"),
      green(),
    ]);
    await merge();
    expect(notices).toEqual([
      expect.stringMatching(/failed once, then passed on the same files[\s\S]*FAIL: port taken/),
    ]);
    expect(compareWithBase).not.toHaveBeenCalled();
    // The second run is the one that counts later.
    await expect(final()).resolves.toMatchObject({ passed: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("names the task after a second failure, and does not run a third time at the end", async () => {
    const { merge, final, notices, run } = setUp([red(), red("FAIL: a clashes again")]);
    await merge();
    expect(notices).toEqual([expect.stringMatching(/Task "t1"[\s\S]*FAIL: a clashes again/)]);
    await expect(final()).resolves.toMatchObject({ passed: false });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run again for a failure that was there before the merge", async () => {
    const { merge, final, notices, run } = setUp([red(), red(), red(), red()]);
    await merge();
    await merge();
    await merge();
    expect(notices).toHaveLength(1);
    // Seen twice at the first merge and once at each later one.
    await expect(final()).resolves.toMatchObject({ passed: false });
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("runs again when a later merge brings another failure", async () => {
    const { merge, notices, run } = setUp([red(), red(), red("FAIL: b"), red("FAIL: b")]);
    await merge();
    await merge();
    expect(notices[1]).toContain('Task "t2"');
    expect(run).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["took too long to be run twice", red("FAIL", { durationMs: 4 * MINUTE + 1 })],
    ["did not say how long it took", red("FAIL", { durationMs: undefined })],
  ])("is acted on at once when it %s", async (_why, outcome) => {
    const { merge, notices, run } = setUp([outcome]);
    await merge();
    expect(notices).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is not run again after a time-out", async () => {
    const { merge, notices, run } = setUp([red("slow", { timedOut: true })]);
    await merge();
    expect(notices).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is acted on as first seen when the second run gives no answer", async () => {
    const { merge, final, notices, run } = setUp([red("FAIL: a"), red("", { timedOut: true })]);
    await merge();
    expect(notices).toEqual([expect.stringMatching(/Task "t1"[\s\S]*FAIL: a/)]);
    await expect(final()).resolves.toMatchObject({ passed: false, tail: "FAIL: a" });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("the final check", () => {
  it("runs a new failure once more before anyone is asked to fix it", async () => {
    const { final, notices, run } = setUp([red("FAIL: port taken"), green()]);
    await expect(final()).resolves.toMatchObject({ passed: true });
    expect(notices).toEqual([expect.stringContaining("failed once, then passed")]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("gives the second failure when there is one", async () => {
    const { final, notices, run } = setUp([red("first"), red("second")]);
    await expect(final()).resolves.toMatchObject({ passed: false, tail: "second" });
    expect(notices).toEqual([]);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("the check before a review", () => {
  function review(outcomes: Outcome[]) {
    const { run } = scripted(outcomes);
    const said: string[] = [];
    const git = {
      createCheckpoint: async () => "checkpoint",
      changedOnDisk: async () => [],
      restoreCheckpoint: async () => ({ left: [], unlinked: [] }),
      deleteCheckpoints: async () => [],
      diff: async () => ({ baseRef: null, files: [] }),
    } as unknown as WorkspaceGit;
    const checks = new TeamChecks({
      git,
      worktreesDir: "/worktrees",
      folderSettings: { given: () => new Map() },
      restores: { run: (_folder, restore) => restore() },
      checkRunner: { run },
      persistence: { postSystem: (_id: string, text: string) => said.push(text) } as never,
    });
    const input = { cwd: "/wt", scope: "s", command: COMMAND, label: 'Task "a"' };
    const { signal } = new AbortController();
    const result = checks.runIn(aTeamRun(), { ...input, confirmFailure: true }, signal);
    return { result, run, said };
  }

  it("counts as passed when a quick failure does not come back, and the run is told", async () => {
    const { result, run, said } = review([red("FAIL: port taken"), green()]);
    await expect(result).resolves.toMatchObject({ passed: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect(said).toEqual([
      expect.stringMatching(/^Task "a"[\s\S]*failed once, then passed[\s\S]*FAIL: port taken/),
    ]);
  });

  it("shows the second failure to the reviewers", async () => {
    const { result, run } = review([red("first"), red("second")]);
    await expect(result).resolves.toMatchObject({ passed: false, tail: "second" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("is not run again when it takes more than two minutes", async () => {
    const { result, run } = review([red("FAIL", { durationMs: 2 * MINUTE + 1 })]);
    await expect(result).resolves.toMatchObject({ passed: false, durationMs: 2 * MINUTE + 1 });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
