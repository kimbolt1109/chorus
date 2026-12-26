import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { PlannedTask, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlaybookService } from "@/domain/playbook/playbookService.js";
import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import { scriptedTurns, lessonsReply } from "@tests/support/playbook.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const PASS = { decision: "pass", score: 95, summary: "Met", issues: [] };
const WAIT_MS = 150_000;

function planned(id: string, overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    title: id,
    brief: `Write ${id}.txt`,
    dependsOn: [],
    area: [`${id}.txt`],
    kind: "implement",
    difficulty: "easy",
    topology: "solo",
    acceptance: [`${id}.txt exists`],
    ...overrides,
  };
}

/** A worker writes its task's file once `writes` says so; every reviewer passes. */
function script(
  tasks: PlannedTask[],
  writes: (turn: RecordedTurn) => boolean = () => true,
  openQuestions: string[] = [],
) {
  return (turn: RecordedTurn): string => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
    }
    if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
    const taskId = turn.thread.team?.taskId ?? "";
    if (writes(turn)) {
      writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), "done\n");
    }
    return fencedBlock("chorus-result", {
      summary: `Wrote ${taskId}`,
      filesChanged: [`${taskId}.txt`],
      checks: [],
      openQuestions,
    });
  };
}

const isBase = (cwd: string): boolean => basename(cwd).startsWith("baseline-");

/** Records where the check ran; `passes` decides by folder. */
function checkIn(passes: (cwd: string) => boolean) {
  const folders: string[] = [];
  const runner: CheckCommandRunner = {
    run: async (cwd, command) => {
      folders.push(cwd);
      const passed = passes(cwd);
      return { command, passed, exitCode: passed ? 0 : 1, tail: passed ? "ok" : "1 failed" };
    },
  };
  return { runner, folders };
}

async function start(
  harness: TeamTestHarness,
  options: Partial<TeamOptions> = {},
): Promise<string> {
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Write the files",
    options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false, ...options }),
  });
  return run.id;
}

const finished = (harness: TeamTestHarness, runId: string) =>
  harness.waitForRun(runId, ({ status }) => status === "awaiting_final_approval", WAIT_MS);

const turnsOf = (harness: TeamTestHarness, role: string) =>
  harness.turns.filter((turn) => turn.thread.team?.role === role);

describe("the check on the base commit", () => {
  it("is taken once, told to reviewers, and scores no lesson when it already fails", async () => {
    let playbook: PlaybookService | null = null;
    const check = checkIn(() => false);
    const harness = createTeamHarness({
      script: script([planned("alpha"), planned("beta")]),
      checkCommand: "pnpm test",
      checkRunner: check.runner,
      lessons: (rig, providers) => {
        let next = 0;
        playbook = new PlaybookService({
          store: rig.store,
          providers,
          turns: scriptedTurns(lessonsReply({})),
          mode: () => "suggest",
          clock: () => new Date().toISOString(),
          newId: () => `id-${(next += 1)}`,
        });
        return playbook;
      },
    });
    const { id } = playbook!.save({ role: "builder", projectId: null, rule: "Read the callers." });
    playbook!.decide({ lessonId: id, action: "try" });

    const runId = await start(harness);
    await finished(harness, runId);

    expect(check.folders.filter(isBase)).toHaveLength(1);
    const reviews = turnsOf(harness, "reviewer");
    expect(reviews).toHaveLength(2);
    for (const review of reviews) expect(review.prompt).toContain("was failing before this task");
    expect(harness.rig.store.getTeamRun(runId)?.baseCheck).toMatchObject({ passed: false });
    expect(playbook!.snapshot().lessons[0]!.lesson.results).toEqual([]);
    // The throwaway folder of the base commit is gone again.
    expect(harness.repo.git("worktree", "list")).not.toContain("baseline-");
  });

  it("is not taken while every task passes the check", async () => {
    const check = checkIn(() => true);
    const harness = createTeamHarness({
      script: script([planned("alpha")]),
      checkCommand: "pnpm test",
      checkRunner: check.runner,
    });
    await finished(harness, await start(harness));
    expect(check.folders.filter(isBase)).toEqual([]);
  });

  it("runs with no reviewers at all", async () => {
    const check = checkIn(() => true);
    const harness = createTeamHarness({
      script: script([planned("alpha")]),
      checkCommand: "pnpm test",
      checkRunner: check.runner,
    });
    const runId = await start(harness, { reviewersPerTask: 0 });
    await finished(harness, runId);

    const [task] = harness.rig.store.listTeamTasks(runId);
    expect(task?.status).toBe("merged");
    expect(task?.checks?.map(({ round, passed }) => [round, passed])).toEqual([[1, true]]);
    expect(turnsOf(harness, "reviewer")).toEqual([]);
  });
});

describe("an implementation task that changed nothing", () => {
  it("goes back to its worker without a reviewer, and merges once it has a change", async () => {
    const harness = createTeamHarness({
      script: script([planned("alpha")], (turn) => turn.turnIndex > 1),
    });
    const runId = await start(harness);
    await finished(harness, runId);

    const workers = turnsOf(harness, "worker");
    expect(workers).toHaveLength(2);
    expect(workers[1]!.prompt).toContain("no file changed");
    expect(turnsOf(harness, "reviewer")).toHaveLength(1);
    expect(harness.rig.store.listTeamTasks(runId)[0]?.status).toBe("merged");
  });

  it("goes to reviewers from the second round on when the worker says why", async () => {
    const reason = "alpha.txt already says this, so nothing needs to change.";
    const harness = createTeamHarness({
      script: script([planned("alpha")], () => false, [reason]),
    });
    const runId = await start(harness);
    await finished(harness, runId);

    expect(turnsOf(harness, "worker")).toHaveLength(2);
    const reviews = turnsOf(harness, "reviewer");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.prompt).toContain(reason);
    expect(reviews[0]!.prompt).toContain("no file changed");
    expect(harness.rig.store.listTeamTasks(runId)[0]?.status).toBe("merged");
  });

  it("passes with a reason on the second round when the run wants no reviewers", async () => {
    const harness = createTeamHarness({
      script: script([planned("alpha")], () => false, ["Nothing needs to change."]),
    });
    const runId = await start(harness, { reviewersPerTask: 0 });
    await finished(harness, runId);

    expect(turnsOf(harness, "worker")).toHaveLength(2);
    expect(harness.rig.store.listTeamTasks(runId)[0]?.status).toBe("merged");
  });

  it("is never passed without a reason, even with no reviewers", async () => {
    const harness = createTeamHarness({ script: script([planned("alpha")], () => false) });
    const runId = await start(harness, { reviewersPerTask: 0, maxReviewRounds: 2 });
    const task = await harness.waitForTask(
      runId,
      "alpha",
      ({ status }) => status === "escalated",
      WAIT_MS,
    );
    expect(task.escalation).toContain("after 2 of 2 rounds");
    expect(turnsOf(harness, "worker")).toHaveLength(2);
  });

  it("is left alone when the task is not an implementation", async () => {
    const harness = createTeamHarness({
      script: script([planned("alpha", { kind: "research" })], () => false),
    });
    await finished(harness, await start(harness));
    expect(turnsOf(harness, "worker")).toHaveLength(1);
  });
});
