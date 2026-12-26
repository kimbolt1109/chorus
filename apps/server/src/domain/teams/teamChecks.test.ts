import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aProject, aTeamRun } from "@tests/support/entities.js";

import { TeamChecks } from "./teamChecks.js";
import type { CheckCommandRunner } from "./teamPorts.js";

function setUp(runCheck: CheckCommandRunner["run"], baseRef = "abc123") {
  let run = aTeamRun({ baseRef });
  const git = {
    createWorktree: vi.fn(async () => undefined),
    removeWorktree: vi.fn(async () => undefined),
  } as unknown as WorkspaceGit;
  const persistence = {
    getRun: () => run,
    updateRun: (_id: string, mutate: (current: typeof run) => typeof run) => (run = mutate(run)),
    postSystem: vi.fn(),
    idGenerator: () => "0123456789abcdef",
  } as unknown as ConstructorParameters<typeof TeamChecks>[0]["persistence"];
  const checks = new TeamChecks({
    git,
    persistence,
    worktreesDir: "/worktrees",
    checkRunner: { run: runCheck },
  });
  return { checks, git, run: () => run };
}

const failing: CheckCommandRunner["run"] = async (_cwd, command) => ({
  command,
  passed: false,
  exitCode: 1,
  tail: "1 failed",
});

describe("TeamChecks", () => {
  it("has a command only when the run or project names one and left the check on", () => {
    const { checks, run } = setUp(failing);
    const project = aProject({ checkCommand: " pnpm test " });
    expect(checks.commandFor(run(), project)).toBe("pnpm test");
    expect(checks.commandFor(run(), aProject({ checkCommand: null }))).toBeNull();
    const off = { ...run(), options: { ...run().options, checkBeforeReview: false } };
    expect(checks.commandFor(off, project)).toBeNull();
  });

  it("takes the base check once, however many ask at the same time, and keeps it", async () => {
    const work = vi.fn(failing);
    const { checks, git, run } = setUp(work);
    const ask = () => checks.baseline(run(), aProject(), "pnpm test", new AbortController().signal);

    const [first, second] = await Promise.all([ask(), ask()]);
    await ask();

    expect(first).toEqual({ command: "pnpm test", passed: false, tail: "1 failed" });
    expect(second).toEqual(first);
    expect(work).toHaveBeenCalledOnce();
    expect(run().baseCheck).toEqual(first);
    expect(git.removeWorktree).toHaveBeenCalledOnce();
  });

  it("keeps nothing from a base check that was cancelled", async () => {
    const controller = new AbortController();
    const { checks, git, run } = setUp(async (cwd, command) => {
      controller.abort();
      return failing(cwd, command);
    });

    await expect(
      checks.baseline(run(), aProject(), "pnpm test", controller.signal),
    ).resolves.toBeNull();

    expect(run().baseCheck).toBeUndefined();
    expect(git.removeWorktree).toHaveBeenCalledOnce();
  });
});
