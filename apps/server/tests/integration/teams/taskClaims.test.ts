import { ConflictError, type TeamTaskStatus } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, failed, result, startRun, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function gate(): { open: () => void; opened: Promise<void> } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** One failed task whose next attempts all succeed. */
async function oneFailedTask() {
  const started = await startRun({
    options: { reviewersPerTask: 0 },
    worker: (turn, call) => {
      write(turn, "alpha.txt", `attempt ${call}\n`);
      return call === 1 ? failed("boom") : result();
    },
  });
  await started.escalate();
  return started;
}

/**
 * Two finished tasks: one is merging, held at a gate, and the other passed and waits its turn.
 * `slowRemoval` is awaited before the waiting task's folder is removed.
 */
async function oneMergingOneWaiting(slowRemoval: (status: () => TeamTaskStatus) => Promise<void>) {
  const merging = gate();
  const harness = createTeamHarness({
    script: (turn) => {
      const team = turn.thread.team;
      if (team?.role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const plan = (id: string) => ({ ...ALPHA, id, title: id, area: [`${id}.txt`] });
        const tasks = [plan("one"), plan("two")];
        return fencedBlock("chorus-plan", { summary: "Two", risks: [], tasks });
      }
      write(turn, `${team?.taskId}.txt`);
      return result();
    },
  });
  const { git } = harness;
  const { merge, removeWorktree } = git;
  let merges = 0;
  git.merge = async (...args) => {
    merges += 1;
    if (merges === 1) await merging.opened;
    return merge(...args);
  };
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "two things",
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 0 }),
  });
  const tasks = () => harness.rig.store.listTeamTasks(run.id);
  await vi.waitFor(
    () => {
      expect(
        tasks()
          .map((task) => task.status)
          .sort(),
      ).toEqual(["merging", "passed"]);
    },
    { timeout: WAIT_MS, interval: 50 },
  );
  const waiting = tasks().find((task) => task.status === "passed")!.id;
  const statusOf = () => tasks().find((task) => task.id === waiting)!.status;
  git.removeWorktree = async (repo, path) => {
    if (path.includes(`${waiting}-`)) await slowRemoval(statusOf);
    return removeWorktree(repo, path);
  };
  return { harness, run, waiting, statusOf, letMergeEnd: merging.open, merges: () => merges };
}

/** Waits until the skipped task gets to `status`, or long enough to know that it will not. */
const until = (status: TeamTaskStatus) => async (current: () => TeamTaskStatus) => {
  const end = Date.now() + 8_000;
  while (current() !== status && Date.now() < end) await sleep(20);
};

describe("two people changing one task", () => {
  it.each([0, 40])(
    "starts one worker for two retries %i ms apart and refuses the second",
    async (gap) => {
      const started = await oneFailedTask();

      const both = await Promise.allSettled([
        started.retry(),
        sleep(gap).then(() => started.retry()),
      ]);

      expect(both.map((answer) => answer.status)).toEqual(["fulfilled", "rejected"]);
      expect(both[1]).toMatchObject({
        reason: expect.objectContaining({ message: "This task is already being changed" }),
      });
      expect((both[1] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
      await started.settle();
      expect(started.turnsOf("worker")).toHaveLength(2);
      expect(started.merged("alpha.txt")).toBe("attempt 2");
    },
  );

  it.each(["merged", "merging"] as const)(
    "keeps a skipped task out of the branch when its folder is slow to go (%s)",
    async (outcome) => {
      const rig = await oneMergingOneWaiting(until(outcome));

      const skip = rig.harness.service.skipTask({ runId: rig.run.id, taskId: rig.waiting });
      rig.letMergeEnd();
      await skip;

      const run = await rig.harness.waitForRun(
        rig.run.id,
        (r) => r.status === "awaiting_final_approval",
        WAIT_MS,
      );
      expect(rig.merges()).toBe(1);
      expect(rig.statusOf()).toBe("skipped");
      const files = rig.harness.repo.git("ls-tree", "--name-only", run.integrationBranch!);
      expect(files).not.toContain(`${rig.waiting}.txt`);
      expect(files).toContain(rig.waiting === "one" ? "two.txt" : "one.txt");
    },
  );

  it("leaves nothing to run when the run is cancelled during a retry", async () => {
    const started = await oneFailedTask();
    const { git, rig, service } = started.harness;
    const { listWorktrees } = git;
    const retrying = gate();
    git.listWorktrees = async (repo) => {
      git.listWorktrees = listWorktrees;
      retrying.open();
      await started.harness.waitForRun(started.run.id, (run) => run.status === "cancelled");
      return listWorktrees(repo);
    };

    const retry = started.retry().catch((error: unknown) => error);
    await retrying.opened;
    await service.cancel({ runId: started.run.id });

    expect(await retry).toBeInstanceOf(ConflictError);
    expect(rig.store.getTeamRun(started.run.id)!.status).toBe("cancelled");
    expect(started.task().status).toBe("cancelled");
    expect(started.turnsOf("worker")).toHaveLength(1);
    expect((await listWorktrees(started.harness.repo.dir)).map((entry) => entry.branch)).toEqual([
      "main",
    ]);
  });
});
