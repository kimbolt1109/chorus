import { existsSync, writeFileSync } from "node:fs";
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
  type CreateHarnessOptions,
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

/** Fails wherever `output` gives a text for the folder, and passes elsewhere. */
function checkSaying(output: (cwd: string) => string | null): CheckCommandRunner {
  return {
    run: async (cwd, command) => {
      const tail = output(cwd);
      return {
        command,
        passed: tail === null,
        exitCode: tail === null ? 0 : 1,
        tail: tail ?? "ok",
      };
    },
  };
}

/** A playbook with one builder lesson on trial, so that every scored task leaves one result. */
function trial() {
  let playbook: PlaybookService | null = null;
  const lessons: NonNullable<CreateHarnessOptions["lessons"]> = (rig, providers) => {
    let next = 0;
    playbook = new PlaybookService({
      store: rig.store,
      providers,
      turns: scriptedTurns(lessonsReply({})),
      mode: () => "suggest",
      clock: () => new Date().toISOString(),
      newId: () => `id-${(next += 1)}`,
    });
    const rule = "Read the callers.";
    const { id } = playbook.save({ role: "builder", projectId: null, rule });
    playbook.decide({ lessonId: id, action: "try" });
    return playbook;
  };
  const passed = () =>
    playbook!.snapshot().lessons[0]!.lesson.results.map((result) => result.passed);
  return { lessons, passed };
}

const reviewOf = (harness: TeamTestHarness, taskId: string) =>
  turnsOf(harness, "reviewer").find((turn) => turn.thread.team?.taskId === taskId)!.prompt;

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
  it("is taken once, told to reviewers, and scores no task that only fails that way", async () => {
    const check = checkIn(() => false);
    const scored = trial();
    const harness = createTeamHarness({
      script: script([planned("alpha"), planned("beta")]),
      checkCommand: "pnpm test",
      checkRunner: check.runner,
      lessons: scored.lessons,
    });

    const runId = await start(harness);
    await finished(harness, runId);

    expect(check.folders.filter(isBase)).toHaveLength(1);
    const reviews = turnsOf(harness, "reviewer");
    expect(reviews).toHaveLength(2);
    for (const review of reviews) expect(review.prompt).toContain("was failing before this task");
    expect(harness.rig.store.getTeamRun(runId)?.baseChecks).toMatchObject([{ passed: false }]);
    expect(scored.passed()).toEqual([]);
    // The throwaway folder of the base commit is gone again.
    expect(harness.repo.git("worktree", "list")).not.toContain("baseline-");
  });

  it("keeps a failure on its task when the base fails differently, and scores a pass", async () => {
    const scored = trial();
    const harness = createTeamHarness({
      script: script([planned("alpha"), planned("beta")]),
      checkCommand: "pnpm test",
      lessons: scored.lessons,
      checkRunner: checkSaying((cwd) => {
        if (isBase(cwd)) return "Error: Cannot find module 'dep'";
        return basename(cwd).startsWith("alpha") ? "AssertionError: expected 1 to be 2" : null;
      }),
    });

    const runId = await start(harness);
    await finished(harness, runId);

    expect(reviewOf(harness, "alpha")).toContain("but differently");
    expect(reviewOf(harness, "alpha")).not.toContain("was failing before this task");
    expect(scored.passed().sort()).toEqual([false, true]);
    expect(harness.rig.store.getTeamRun(runId)?.baseChecks).toMatchObject([{ passed: false }]);
  });

  it("is taken on the commit each task branched from, not the run's", async () => {
    const scored = trial();
    const harness = createTeamHarness({
      script: script([planned("alpha"), planned("beta", { dependsOn: ["alpha"] })]),
      checkCommand: "pnpm test",
      lessons: scored.lessons,
      // Alpha's file breaks the suite, and is merged all the same.
      checkRunner: checkSaying((cwd) =>
        !cwd.endsWith("integration") && existsSync(join(cwd, "alpha.txt"))
          ? "AssertionError: alpha is broken"
          : null,
      ),
    });

    const runId = await start(harness);
    await finished(harness, runId);

    expect(reviewOf(harness, "alpha")).toContain("so this failure is new");
    expect(reviewOf(harness, "beta")).toContain("was failing before this task");
    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.baseChecks?.map((entry) => entry.passed)).toEqual([true, false]);
    expect(run.baseChecks?.[0]?.commit).toBe(run.baseRef);
    expect(run.baseChecks?.[1]?.commit).not.toBe(run.baseRef);
    const tasks = harness.rig.store.listTeamTasks(runId);
    const flags = tasks.map((task) => [task.id, task.checks?.[0]?.alreadyFailing === true]);
    expect(flags.sort()).toEqual([
      ["alpha", false],
      ["beta", true],
    ]);
    // Alpha broke it and is scored for that; beta inherited it and is not scored.
    expect(scored.passed()).toEqual([false]);
  });

  it("leaves no folder behind when the run is cleaned up", async () => {
    const harness = createTeamHarness({ script: script([planned("alpha")]) });
    const runId = await start(harness, { requirePlanApproval: true });
    await harness.waitForRun(runId, ({ status }) => status === "awaiting_plan_approval", WAIT_MS);
    // What a server killed in the middle of a base check leaves behind.
    const commit = harness.repo.git("rev-parse", "HEAD").trim();
    const leave = async (folder: string) => {
      const path = join(harness.worktreesDir, folder, "baseline-deadbeef");
      const options = { path, branch: commit, baseRef: commit, existingBranch: true };
      await harness.git.createWorktree(harness.project.path, options);
      return path;
    };
    const own = await leave(`team-${runId}`);
    const another = await leave("team-another-run");

    await harness.service.cancel({ runId });

    expect(existsSync(own)).toBe(false);
    expect(existsSync(another)).toBe(true);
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
