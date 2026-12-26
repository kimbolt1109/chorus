import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aProject, aTeamRun } from "@tests/support/entities.js";

import { TeamChecks } from "./teamChecks.js";
import type { CheckCommandRunner, CheckRunResult } from "./teamPorts.js";

function setUp(runCheck: CheckCommandRunner["run"]) {
  let run = aTeamRun({ baseRef: "abc123" });
  const git = {
    createWorktree: vi.fn(async () => undefined),
    removeWorktree: vi.fn(async () => undefined),
    // What putting a task folder back after its check needs.
    createCheckpoint: vi.fn(async () => "0123456789abcdef"),
    diff: vi.fn(async () => ({ files: [] })),
    restoreCheckpoint: vi.fn(async () => undefined),
    deleteCheckpoints: vi.fn(async () => 1),
  } as unknown as WorkspaceGit;
  const persistence = {
    getRun: () => run,
    updateRun: (_id: string, mutate: (current: typeof run) => typeof run) => (run = mutate(run)),
    postSystem: vi.fn(),
    idGenerator: () => "0123456789abcdef",
  } as unknown as ConstructorParameters<typeof TeamChecks>[0]["persistence"];
  const create = () =>
    new TeamChecks({
      git,
      persistence,
      worktreesDir: "/worktrees",
      checkRunner: { run: runCheck },
    });
  const checks = create();
  const compare = (
    failed: { commit?: string; output?: string; folder?: string } = {},
    signal = new AbortController().signal,
    using = checks,
  ) =>
    using.compareWithBase(
      run,
      aProject(),
      { command: "pnpm test", commit: "c1", output: "1 failed", folder: "/wt/task", ...failed },
      signal,
    );
  return { checks, compare, create, git, persistence, run: () => run };
}

const failed = (command: string, tail: string): CheckRunResult => ({
  command,
  passed: false,
  exitCode: 1,
  tail,
});

const failing: CheckCommandRunner["run"] = async (_cwd, command) => failed(command, "1 failed");

describe("TeamChecks", () => {
  it("has a command only when the run or project names one and left the check on", () => {
    const { checks, run } = setUp(failing);
    const project = aProject({ checkCommand: " pnpm test " });
    expect(checks.commandFor(run(), project)).toBe("pnpm test");
    expect(checks.commandFor(run(), aProject({ checkCommand: null }))).toBeNull();
    const off = { ...run(), options: { ...run().options, checkBeforeReview: false } };
    expect(checks.commandFor(off, project)).toBeNull();
  });

  it("gives back all the output of a run beside the tail that is kept", async () => {
    const { checks, run } = setUp(async (_cwd, command) => failed(command, "x".repeat(9_000)));
    const result = await checks.runIn(
      run(),
      { cwd: "/wt/task", scope: "s", command: "pnpm test", label: "Task" },
      new AbortController().signal,
    );
    expect(result?.output).toHaveLength(9_000);
    expect(result?.tail).toHaveLength(4_000);
  });

  it("takes the base check once per commit, however many ask at the same time", async () => {
    const work = vi.fn(failing);
    const { compare, git, run } = setUp(work);

    const [first, second] = await Promise.all([compare(), compare()]);
    await compare();

    const base = { command: "pnpm test", passed: false, tail: "1 failed", commit: "c1" };
    expect(first).toEqual({ base, sameFailure: true });
    expect(second).toEqual(first);
    expect(work).toHaveBeenCalledOnce();
    expect(run().baseChecks).toEqual([base]);
    expect(git.removeWorktree).toHaveBeenCalledOnce();

    await compare({ commit: "c2" });
    expect(work).toHaveBeenCalledTimes(2);
    expect(run().baseChecks?.map((check) => check.commit)).toEqual(["c1", "c2"]);
  });

  it("reuses the base check kept on the run after a restart", async () => {
    const work = vi.fn(failing);
    const { compare, create } = setUp(work);
    await compare();
    await expect(compare({}, undefined, create())).resolves.toMatchObject({ sameFailure: true });
    expect(work).toHaveBeenCalledOnce();
  });

  it("calls a failure the same only when it matches what the commit already prints", async () => {
    const { compare, run } = setUp(async (cwd, command) =>
      failed(command, `Error: Cannot find module 'dep'\n    at ${cwd}/a.js:1:1`),
    );
    await expect(compare({ output: "AssertionError: 1 is not 2" })).resolves.toMatchObject({
      sameFailure: false,
    });
    await expect(
      compare({ output: "Error: Cannot find module 'dep'\n    at /wt/task/a.js:1:1" }),
    ).resolves.toMatchObject({ sameFailure: true });
    // The base folder is named neither on the run nor in prompts.
    expect(run().baseChecks?.[0]?.tail).not.toContain("baseline-");
  });

  it("never calls a failure the same as a base check that passes", async () => {
    const { compare } = setUp(async (_cwd, command) => ({
      command,
      passed: true,
      exitCode: 0,
      tail: "1 failed",
    }));
    await expect(compare()).resolves.toMatchObject({ sameFailure: false });
  });

  it("keeps nothing from a base check that timed out, and takes it again", async () => {
    const work = vi.fn<CheckCommandRunner["run"]>(async (_cwd, command) => ({
      ...failed(command, "[check command timed out after 600000ms]"),
      exitCode: null,
      timedOut: true,
    }));
    const { compare, git, run } = setUp(work);

    await expect(compare()).resolves.toBeNull();
    await expect(compare()).resolves.toBeNull();

    expect(run().baseChecks).toBeUndefined();
    expect(work).toHaveBeenCalledTimes(2);
    expect(git.removeWorktree).toHaveBeenCalledTimes(2);
  });

  it("keeps nothing from a base check that was cancelled", async () => {
    const controller = new AbortController();
    const { compare, git, run } = setUp(async (cwd, command) => {
      controller.abort();
      return failing(cwd, command);
    });

    await expect(compare({}, controller.signal)).resolves.toBeNull();

    expect(run().baseChecks).toBeUndefined();
    expect(git.removeWorktree).toHaveBeenCalledOnce();
  });
});
