import { ConflictError, type TeamTaskStatus } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { FolderSettings } from "@/domain/teams/folderSettings.js";
import { TaskClaims } from "@/domain/teams/taskClaims.js";
import { TeamIntegration } from "@/domain/teams/teamIntegration.js";
import { TeamPersistence } from "@/domain/teams/teamPersistence.js";
import { TeamRunDriver } from "@/domain/teams/teamRunDriver.js";
import { aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, failed, result, startRun, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  CODEX_REF,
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

describe("the scheduler", () => {
  it("does not start a task that is being changed, and starts it afterwards", async () => {
    const harness = createTeamHarness({
      script: (turn) => {
        write(turn, `${turn.thread.team?.taskId}.txt`);
        return result();
      },
    });
    const { git, rig, project, worktreesDir, threads, providers, bridge } = harness;
    const ready = (id: string) => {
      const planned = { ...aTeamTask().planned, id, area: [`${id}.txt`] };
      return aTeamTask({ runId: "run-1", id, status: "ready", planned });
    };
    rig.unitOfWork.run((tx) => {
      tx.putTeamRun(
        aTeamRun({
          id: "run-1",
          projectId: project.id,
          options: defaultTeamOptions({ reviewersPerTask: 0 }),
          baseRef: harness.repo.git("rev-parse", "HEAD"),
          integrationBranch: "chorus/team/run-1",
        }),
      );
      tx.putTeamTask(ready("claimed"));
      tx.putTeamTask(ready("free"));
    });
    const claims = new TaskClaims();
    const restores = new FolderRestores(git);
    const checkRunner = { run: vi.fn() };
    const persistence = new TeamPersistence(rig.store, rig.unitOfWork);
    const folderSettings = new FolderSettings(git, persistence, () => false);
    const folders = { git, folderSettings, restores, worktreesDir };
    const shared = { ...folders, threads, providers, checkRunner };
    const driver = new TeamRunDriver({
      ...shared,
      runId: "run-1",
      store: rig.store,
      persistence,
      bridge,
      integration: new TeamIntegration(shared),
      claims,
      bridgeBaseUrl: () => null,
      getGlobalActiveSessions: () => ({}),
      handOver: () => Promise.reject(new Error("nothing is handed over here")),
    });
    const merged = (id: string) =>
      harness.waitForTask("run-1", id, (task) => task.status === "merged", WAIT_MS);
    const started = () => harness.turns.map((turn) => turn.thread.team?.taskId);

    await claims.hold("run-1", "claimed", async () => {
      driver.startRunning();
      await merged("free");
    });
    expect(started()).toEqual(["free"]);

    driver.kickScheduler();
    await merged("claimed");
    expect(started()).toEqual(["free", "claimed"]);
    await driver.stop();
  });
});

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

  it("says once what became of the files when skipping the only task ends the run", async () => {
    const started = await oneFailedTask();
    const { git, service, waitForRun } = started.harness;
    const { createCheckpoint } = git;
    // Copying the task's files takes until the failed run has looked at its folders, or 3 s.
    git.createCheckpoint = async (...args) => {
      const end = Date.now() + 3_000;
      while (!started.messages().includes("stays") && Date.now() < end) await sleep(20);
      return createCheckpoint(...args);
    };

    await service.skipTask({ runId: started.run.id, taskId: "alpha" });
    await waitForRun(started.run.id, (run) => run.status === "failed", WAIT_MS);
    await service.shutdown();

    const said = started
      .messages()
      .split("\n")
      .filter((line) => line.includes("alpha.txt"));
    expect(said).toEqual([expect.stringMatching(/are kept in commit [0-9a-f]{12}/)]);
  });

  it("does not give a task to someone else while it is being retried", async () => {
    const started = await oneFailedTask();
    const { git, service } = started.harness;
    const { listWorktrees } = git;
    const retrying = gate();
    const goOn = gate();
    git.listWorktrees = async (repo) => {
      git.listWorktrees = listWorktrees;
      retrying.open();
      await goOn.opened;
      return listWorktrees(repo);
    };
    const assign = () =>
      service.assign({ runId: started.run.id, taskId: "alpha", assignee: CODEX_REF });

    const retry = started.retry();
    await retrying.opened;
    await expect(assign()).rejects.toThrow("This task is already being changed");
    goOn.open();
    await retry;
    await started.settle();
  });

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
