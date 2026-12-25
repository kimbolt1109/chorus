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

describe("lesson scoring", () => {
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
