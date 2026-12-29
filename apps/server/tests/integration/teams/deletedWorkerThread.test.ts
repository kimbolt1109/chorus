import type { PlannedTask } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun } from "./quotaRig.js";
import { folderOf, readIfThere, result, WAIT_MS, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

afterEach(cleanupTeamHarnesses);

const HALF = "half\n";
const CARRIED = "Its work is already in this folder";
const stage = (id: string) => ({
  id,
  kind: "implement" as const,
  difficulty: "easy" as const,
  title: id,
  brief: `Do ${id}`,
});
const PLANS: Array<[string, Partial<PlannedTask>]> = [
  ["solo", {}],
  ["debate", { topology: "debate" }],
  ["pipeline", { topology: "pipeline", stages: [stage("first"), stage("second")] }],
];

/** claude-main runs into a limit after half of the work, and its thread is deleted. */
async function start(hoursToReset: number | null, plan: Partial<PlannedTask> = {}) {
  const found: Array<string | null> = [];
  const isAtWork = ({ thread }: RecordedTurn) =>
    plan.topology !== "debate" || thread.title.startsWith("Implementer");
  const run = await startQuotaRun({
    plan,
    options: { routing: routedTo([CLAUDE], { reviewers: [AGY], judges: [AGY] }) },
    judge: () =>
      fencedBlock("chorus-judge", { winner: "A", reasons: "r", synthesis: "Map", scores: [] }),
    worker: (turn, limit) => {
      if (!isAtWork(turn)) return result();
      found.push(readIfThere(folderOf(turn), "half.txt"));
      if (found.length === 1) {
        write(turn, "half.txt", HALF);
        return limit(hoursToReset);
      }
      write(turn, "alpha.txt");
      return result();
    },
  });
  const { harness } = run;
  const task =
    hoursToReset === null
      ? await run.until(({ status }) => status === "escalated")
      : await run.waits();
  const workers = () => run.turnsOf("worker").filter(isAtWork);
  return {
    ...run,
    found,
    workers,
    at: { runId: run.run.id, taskId: task.id },
    branch: task.branch!,
    /** As when its owner deletes the thread: a folder without changes goes with it. */
    deleteThread: async () => {
      const { id, worktree } = workers()[0]!.thread;
      harness.rig.unitOfWork.run((tx) => tx.deleteThread(id));
      await harness.git.removeWorktree(harness.project.path, worktree!.path);
    },
    texts: () =>
      run
        .messages()
        .map(({ text }) => text)
        .join("\n"),
  };
}

describe("the work of an agent whose thread was deleted", { timeout: WAIT_MS }, () => {
  it.each(PLANS)("is gone on from when its account has quota again (%s)", async (_, plan) => {
    const run = await start(2, plan);
    await run.deleteThread();

    run.pass(3);
    await run.settle();

    expect(run.found.slice(0, 2)).toEqual([null, HALF]);
    expect(run.workers()[1]!.prompt).toContain(CARRIED);
    expect(run.file("half.txt")).toBe("half");
    expect(run.workers()[1]!.thread.profileId).toBe(CLAUDE.profileId);
  });

  it("is gone on from by the account that the waiting task is given to", async () => {
    const run = await start(5);
    await run.deleteThread();

    await run.service().assign({ ...run.at, assignee: CODEX });
    await run.settle();

    expect(run.found).toEqual([null, HALF]);
    expect(run.file("half.txt")).toBe("half");
  });

  it("is gone on from when the owner retries the task", async () => {
    const run = await start(null);
    await run.deleteThread();

    await run.service().retryTask(run.at);
    await run.settle();

    expect(run.found).toEqual([null, HALF]);
    expect(run.file("half.txt")).toBe("half");
  });

  it("is measured from the commit that its branch began at", async () => {
    const run = await start(2);
    const { worktree } = run.workers()[0]!.thread;
    await run.deleteThread();

    run.pass(3);
    await run.settle();

    expect(run.workers()[1]!.thread.worktree!.baseRef).toBe(worktree!.baseRef);
  });

  it("is said to be lost when its branch is gone too", async () => {
    const run = await start(2);
    await run.deleteThread();
    run.harness.repo.git("branch", "-D", run.branch);

    run.pass(3);
    await run.settle();

    expect(run.found).toEqual([null, null]);
    expect(run.texts()).toContain(`its branch ${run.branch} is gone`);
  });
});
