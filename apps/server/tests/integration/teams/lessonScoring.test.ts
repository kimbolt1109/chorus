import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NOOP_LESSON_GUIDE } from "@/domain/teams/teamLessons.js";
import type { LessonGuidePort } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

/** A conductor that plans one task and a worker that never sends a result block. */
function silentWorker(turn: RecordedTurn): string {
  if (turn.thread.team?.role !== "conductor") return "I could not do it.";
  return fencedBlock("chorus-plan", {
    summary: "One task",
    risks: [],
    tasks: [
      {
        id: "alpha",
        title: "Alpha",
        brief: "Write alpha.txt",
        dependsOn: [],
        area: ["alpha.txt"],
        kind: "implement",
        difficulty: "easy",
        topology: "solo",
        acceptance: ["alpha.txt exists"],
      },
    ],
  });
}

/** Two attempts at one task: A ends the way `attemptA` says, B writes the file. */
function twoAttempts(attemptA: "garbage" | "outage") {
  return (turn: RecordedTurn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      const plan = { summary: "One task", risks: [], tasks: [bestOfTwo] };
      return fencedBlock("chorus-plan", plan);
    }
    if (role === "reviewer") {
      return fencedBlock("chorus-verdict", {
        decision: "pass",
        score: 95,
        summary: "Ok",
        issues: [],
      });
    }
    if (turn.thread.title.includes("Attempt A")) {
      if (attemptA === "garbage") return "I could not do it.";
      const failure = {
        class: "transport_error" as const,
        message: "pipe closed",
        retryable: true,
      };
      return { runId: "tr-a", status: "failed" as const, finalText: "", failure, tokens: null };
    }
    writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), "alpha\n");
    return fencedBlock("chorus-result", {
      summary: "Wrote alpha",
      filesChanged: ["alpha.txt"],
      checks: [],
      openQuestions: [],
    });
  };
}

const bestOfTwo = {
  id: "alpha",
  title: "Alpha",
  brief: "Write alpha.txt",
  dependsOn: [],
  area: ["alpha.txt"],
  kind: "implement",
  difficulty: "easy",
  topology: "best_of_n",
  n: 2,
  acceptance: ["alpha.txt exists"],
};

/** Attempt A is given the lesson and attempt B is not, so a contest can compare them. */
async function runContest(attemptA: "garbage" | "outage") {
  const attemptsJudged = vi.fn<LessonGuidePort["attemptsJudged"]>(() => []);
  const harness = createTeamHarness({
    script: twoAttempts(attemptA),
    lessons: () => ({
      ...NOOP_LESSON_GUIDE,
      forWorker: ({ attempt }) => ({
        rules: [],
        used: attempt === 0 ? ["l1"] : [],
        heldBack: attempt === 0 ? [] : ["l1"],
      }),
      attemptsJudged,
    }),
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({
      reviewersPerTask: 1,
      requirePlanApproval: false,
      maxParallel: 4,
    }),
  });
  await harness.waitForTask(run.id, "alpha", ({ status }) => status === "merged", 150_000);
  expect(attemptsJudged).toHaveBeenCalledOnce();
  const [, task, winner] = attemptsJudged.mock.calls[0]!;
  expect(winner).toBe(task.activeThreadId);
  return { exposed: task.lessons?.map((entry) => entry.threadId) ?? [], winner };
}

describe("lesson scoring", () => {
  it("compares a lone surviving attempt with the one that returned nothing usable", async () => {
    const { exposed, winner } = await runContest("garbage");
    expect(exposed).toHaveLength(2);
    expect(exposed).toContain(winner);
  });

  it("leaves an attempt that an outage ended out of the comparison", async () => {
    const { exposed, winner } = await runContest("outage");
    expect(exposed).toEqual([winner]);
  });

  it("counts a worker that returns nothing usable against its lessons", async () => {
    const taskFailed = vi.fn<LessonGuidePort["taskFailed"]>(() => []);
    const harness = createTeamHarness({
      script: silentWorker,
      lessons: () => ({ ...NOOP_LESSON_GUIDE, taskFailed }),
    });
    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship alpha",
      options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false }),
    });
    await harness.waitForTask(run.id, "alpha", ({ status }) => status === "escalated", 150_000);
    expect(taskFailed).toHaveBeenCalledOnce();
    expect(taskFailed.mock.calls[0]?.[2]).toBe(
      harness.rig.store.listTeamTasks(run.id)[0]?.workerThreadIds[0],
    );
  });
});
