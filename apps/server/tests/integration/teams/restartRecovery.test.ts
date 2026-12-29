import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { result, WAIT_MS, write } from "./retryRig.js";
import { busyTurns, quitDuring } from "./restartRig.js";
import { cleanupTeamHarnesses } from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** Uriel was quit while the only worker was busy. */
function quitDuringWork() {
  const stopping = busyTurns(1);
  return quitDuring(stopping, { worker: () => stopping.stay() }, { reviewersPerTask: 0 });
}

const writeAlpha = {
  worker: (turn: Parameters<typeof write>[0]) => {
    write(turn, "alpha.txt");
    return result();
  },
};

describe("picking up a run whose folders give trouble", () => {
  it("goes on when git fails once", async () => {
    const started = await quitDuringWork();
    const { git } = started.harness;
    const { listWorktrees } = git;
    let failures = 0;
    git.listWorktrees = async () => {
      git.listWorktrees = listWorktrees;
      failures += 1;
      throw new Error("git worktree list timed out");
    };

    started.restart(writeAlpha);

    expect(await started.settled()).toContain("alpha.txt");
    expect(failures).toBe(1);
  });

  it("fails the run, which can be resumed, when git keeps failing", async () => {
    const started = await quitDuringWork();
    const { git, waitForRun } = started.harness;
    git.listWorktrees = () => Promise.reject(new Error("git worktree list timed out"));

    started.restart(writeAlpha);
    const run = await waitForRun(started.run.id, (r) => r.status !== "running", WAIT_MS);

    expect(run.status).toBe("failed");
    expect(run.failure?.message).toContain("git worktree list timed out");
  });

  it("leaves the run as it is when Uriel is stopped before the second try", async () => {
    const started = await quitDuringWork();
    const { git, rig } = started.harness;
    let failing = (): void => undefined;
    const failure = new Promise<void>((resolve) => (failing = resolve));
    git.listWorktrees = async () => {
      failing();
      throw new Error("git worktree list timed out");
    };

    const service = started.restart(writeAlpha);
    await failure;
    await service.shutdown();

    expect(rig.store.getTeamRun(started.run.id)).toMatchObject({
      status: "running",
      failure: null,
    });
  });

  it("says nothing of a check when none ran and the integration folder is gone", async () => {
    const started = await quitDuringWork();
    const folder = join(started.harness.worktreesDir, `team-${started.run.id}`, "integration");
    renameSync(folder, `${folder}-moved`);

    started.restart(writeAlpha);

    expect(await started.settled()).toContain("alpha.txt");
    expect(existsSync(folder)).toBe(true);
    expect(started.messages().join("\n")).not.toContain("check was cut off");
  });

  it("says nothing of a check when none ran and the folder of a task in review is gone", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      { ...writeAlpha, reviewer: () => stopping.stay() },
      { reviewersPerTask: 1 },
    );
    expect(started.cut.status).toBe("in_review");
    const { store } = started.harness.rig;
    const folder = store.getThread(started.cut.activeThreadId!)!.worktree!.path;
    renameSync(folder, `${folder}-moved`);

    started.restart(writeAlpha);
    const { waitForTask } = started.harness;
    await waitForTask(started.run.id, "alpha", (task) => task.status === "escalated", WAIT_MS);

    expect(started.messages().join("\n")).not.toContain("check was cut off");
  });
});
