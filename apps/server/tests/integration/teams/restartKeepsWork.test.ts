import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { busyTurns, quitDuring } from "./restartRig.js";
import {
  agents,
  ALPHA,
  failed,
  folderOf,
  PASS,
  readIfThere,
  result,
  startRun,
  WAIT_MS,
  write,
} from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const verdict = (over: object = {}) => fencedBlock("chorus-verdict", { ...PASS, ...over });
const SENT_BACK = {
  decision: "fail",
  score: 20,
  issues: [{ severity: "major", description: "Missing beta.txt" }],
};

/** The first line of the run that names a commit, with that commit. */
function copyIn(messages: readonly string[], file: string): string {
  const line = messages.find((text) => text.includes(file) && /commit [0-9a-f]{12}/.test(text));
  expect(line, `a message that says where ${file} is, in ${messages.join(" | ")}`).toBeDefined();
  return /commit ([0-9a-f]{12})/.exec(line!)![1]!;
}

describe("work that was under way when Uriel stopped", () => {
  it("goes on from the worker's folder, committed or not, and says so", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          write(turn, "alpha.txt", "committed half\n");
          repoAt(folderOf(turn)).commit("the worker's own commit");
          write(turn, "more.txt", "uncommitted half\n");
          return stopping.stay();
        },
      },
      { reviewersPerTask: 0 },
    );
    const seen: Array<string | null> = [];

    started.restart({
      worker: (turn) => {
        seen.push(readIfThere(folderOf(turn), "alpha.txt"));
        seen.push(readIfThere(folderOf(turn), "more.txt"));
        return result();
      },
    });

    expect(await started.settled()).toEqual(["README.md", "alpha.txt", "more.txt"]);
    expect(seen).toEqual(["committed half\n", "uncommitted half\n"]);
    const [turn] = started.turnsAfter("worker");
    expect(turn!.prompt).toContain("Its work is already in this folder");
    const said = started.messages().filter((text) => text.includes(started.cut.branch!));
    expect(said).toHaveLength(1);
  });

  it("does not hand a task to the owner for one restart during a review fix", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          write(turn, turn.turnIndex === 1 ? "alpha.txt" : "beta.txt");
          return turn.turnIndex === 1 ? result() : stopping.stay();
        },
        reviewer: () => verdict(SENT_BACK),
      },
      { reviewersPerTask: 1 },
    );
    expect(started.cut).toMatchObject({ status: "running", attempts: 2 });

    started.restart({ worker: () => result() });

    expect(await started.settled()).toEqual(["README.md", "alpha.txt", "beta.txt"]);
    expect(started.turnsAfter("worker")[0]!.prompt).toContain("Missing beta.txt");
  });

  it("asks only the reviewer who had not answered", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          write(turn, "alpha.txt");
          return result();
        },
        reviewer: (turn) => (turn.thread.profileId === "codex-main" ? verdict() : stopping.stay()),
      },
      { reviewersPerTask: 2 },
      { until: (task) => task.verdicts.length === 1 },
    );
    expect(started.cut.status).toBe("in_review");

    started.restart({ worker: () => failed("no worker is needed") });
    await started.settled();

    expect(started.turnsAfter("reviewer").map((turn) => turn.thread.profileId)).toEqual([
      "agy-main",
    ]);
    expect(started.turnsAfter("worker")).toHaveLength(0);
    expect(started.task().verdicts.map((entry) => entry.round)).toEqual([1, 1]);
  });

  it("hands the task to the owner, folder and all, once restarts keep cutting it off", async () => {
    const stopping = busyTurns(1);
    const cutOff = (turns: ReturnType<typeof busyTurns>) => ({
      worker: (turn: RecordedTurn) => {
        write(turn, "alpha.txt", "unfinished\n");
        return turns.stay();
      },
    });
    const started = await quitDuring(stopping, cutOff(stopping), { reviewersPerTask: 0 });
    const { store } = started.harness.rig;
    for (const restarts of [1, 2]) {
      const again = busyTurns(1);
      const service = started.restart(cutOff(again));
      await again.busy;
      expect(started.task()).toMatchObject({ status: "running", restarts });
      const down = service.shutdown();
      again.end();
      await down;
    }

    const next = started.restart({ worker: () => result() });
    const task = await started.harness.waitForTask(
      started.run.id,
      "alpha",
      (t) => t.status === "escalated",
      WAIT_MS,
    );

    expect(task.escalation).toContain("3 times");
    const folder = store.getThread(task.activeThreadId!)!.worktree!.path;
    expect(readIfThere(folder, "alpha.txt")).toBe("unfinished\n");

    await next.retryTask({ runId: started.run.id, taskId: "alpha" });
    expect(await started.settled()).toContain("alpha.txt");
    expect(started.task().restarts).toBeUndefined();
  });

  it("hands the task to the owner when restarts keep cutting off the same fix", async () => {
    const cutOffInFix = (turns: ReturnType<typeof busyTurns>) => ({
      worker: (turn: RecordedTurn) => {
        write(turn, "alpha.txt");
        return turn.turnIndex === 1 ? result() : turns.stay();
      },
      reviewer: () => verdict(SENT_BACK),
    });
    const stopping = busyTurns(1);
    const started = await quitDuring(stopping, cutOffInFix(stopping), { reviewersPerTask: 1 });
    for (const restarts of [1, 2]) {
      const again = busyTurns(1);
      const service = started.restart(cutOffInFix(again));
      await again.busy;
      expect(started.task()).toMatchObject({ status: "running", reviewRound: 1, restarts });
      const down = service.shutdown();
      again.end();
      await down;
    }

    started.restart({ worker: () => result() });
    const { waitForTask } = started.harness;
    const task = await waitForTask(started.run.id, "alpha", (t) => t.status === "escalated");
    expect(task.escalation).toContain("3 times");
  });

  it("goes on with the fix of the chosen attempt, without a second competition", async () => {
    const judge = () =>
      fencedBlock("chorus-judge", { winner: "A", reasons: "fine", synthesis: "", scores: [] });
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          if (turn.thread.team?.role === "judge") return judge();
          write(turn, turn.turnIndex === 1 ? "alpha.txt" : "half.txt");
          return turn.turnIndex === 1 ? result() : stopping.stay();
        },
        reviewer: () => verdict(SENT_BACK),
      },
      { reviewersPerTask: 1, maxParallel: 3 },
      { plan: { topology: "best_of_n", n: 2 } },
    );
    expect(started.cut).toMatchObject({ status: "running", reviewRound: 1 });

    started.restart({
      worker: (turn) => {
        write(turn, "beta.txt");
        return result();
      },
    });

    expect(await started.settled()).toEqual(["README.md", "alpha.txt", "beta.txt", "half.txt"]);
    expect(started.turnsAfter("judge")).toHaveLength(0);
    const [fix, ...more] = started.turnsAfter("worker");
    expect(more).toHaveLength(0);
    expect(fix!.thread.id).toBe(started.cut.activeThreadId);
    expect(fix!.prompt).toContain("Missing beta.txt");
  });

  it("keeps a copy of what competing attempts had not committed", async () => {
    const stopping = busyTurns(2);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          write(turn, `by-${turn.thread.id}.txt`, "half done\n");
          return stopping.stay();
        },
      },
      { reviewersPerTask: 0 },
      { plan: { topology: "best_of_n", n: 2 } },
    );

    for (const id of started.cut.workerThreadIds) {
      const copy = copyIn(started.messages(), `by-${id}.txt`);
      expect(started.harness.repo.git("show", `${copy}:by-${id}.txt`)).toBe("half done");
    }
  });
});

describe("work that is cleared away while Uriel runs", () => {
  const stage = (id: string) => ({
    id,
    title: id,
    brief: `Do ${id}`,
    kind: "implement",
    difficulty: "easy",
  });

  it("keeps a copy of what a failed stage left before the stage starts again", async () => {
    const started = await startRun({
      entries: agents(),
      options: { reviewersPerTask: 0 },
      plan: { ...ALPHA, topology: "pipeline", stages: [stage("draft"), stage("polish")] },
      worker: (turn, call) => {
        if (call === 1) write(turn, "draft.txt");
        if (call !== 2) return result();
        write(turn, "polish.txt", "an hour of work\n");
        return failed("provider overloaded");
      },
    });
    await started.escalate();

    await started.retry();
    await started.settle();

    const copy = copyIn(started.messages().split("\n"), "polish.txt");
    expect(started.harness.repo.git("show", `${copy}:polish.txt`)).toBe("an hour of work");
  });

  it.each(["skip", "cancel"] as const)(
    "keeps a copy of a failed worker's files on %s",
    async (how) => {
      const started = await startRun({
        options: { reviewersPerTask: 0 },
        worker: (turn) => {
          write(turn, "alpha.txt", "not committed\n");
          return failed("boom");
        },
      });
      const task = await started.escalate();
      const { harness, run } = started;
      const folder = harness.rig.store.getThread(task.activeThreadId!)!.worktree!.path;

      if (how === "skip") await harness.service.skipTask({ runId: run.id, taskId: task.id });
      else await harness.service.cancel({ runId: run.id });

      expect(existsSync(join(folder, "alpha.txt"))).toBe(false);
      const copy = copyIn(started.messages().split("\n"), "alpha.txt");
      expect(harness.repo.git("show", `${copy}:alpha.txt`)).toBe("not committed");
    },
  );

  it("keeps the folder of a worker that made a repository in it, and says so once", async () => {
    const started = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn, call) => {
        if (call > 1) {
          write(turn, "alpha.txt");
          return result();
        }
        const own = repoAt(join(folderOf(turn), "sub"));
        own.write("work.txt", "an hour of work\n");
        own.git("init", "--quiet");
        return failed("boom");
      },
    });
    const task = await started.escalate();
    const { harness, run } = started;
    const folder = harness.rig.store.getThread(task.activeThreadId!)!.worktree!.path;

    await started.retry();
    await started.settle();
    await harness.service.finish({ runId: run.id, action: "merge" });

    expect(readIfThere(join(folder, "sub"), "work.txt")).toBe("an hour of work\n");
    expect(started.messages().split(folder)).toHaveLength(2);
    expect(started.merged("alpha.txt")).toBe("alpha");
  });
});
