import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlannedTask, PlaybookMode } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlaybookService } from "@/domain/playbook/playbookService.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "@tests/integration/teams/teamHarness.js";
import { lessonsReply, scriptedTurns, type ScriptedTurns } from "@tests/support/playbook.js";

vi.setConfig({ testTimeout: 120_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const RULE = "End every text file with a line that says ok.";

function plannedTask(id: string, overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    id,
    title: `Write ${id}`,
    brief: `Write ${id}.txt`,
    dependsOn: [],
    area: [`${id}.txt`],
    kind: "implement",
    difficulty: "easy",
    topology: "solo",
    acceptance: [`${id}.txt is complete`],
    ...overrides,
  };
}

/** Workers get it right the first time only when their prompt holds the lesson. */
function loopScript(plan: () => PlannedTask[]) {
  return (turn: RecordedTurn): string => {
    const role = turn.thread.team?.role;
    const taskId = turn.thread.team?.taskId ?? "";
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks: plan() });
    }
    if (role === "worker") {
      const right = turn.prompt.includes(RULE) || turn.turnIndex > 1;
      const text = right ? "text\nok\n" : "text\n";
      writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), text);
      return fencedBlock("chorus-result", {
        summary: right ? "Complete, ends with ok" : "Complete",
        filesChanged: [`${taskId}.txt`],
        checks: [],
        openQuestions: [],
      });
    }
    if (role === "judge") {
      const best = /Candidate (\w)\n\nSummary: Complete, ends with ok/.exec(turn.prompt)?.[1];
      return fencedBlock("chorus-judge", { winner: best ?? "A", reasons: "Best", synthesis: "" });
    }
    const right = turn.prompt.includes("ends with ok");
    return fencedBlock("chorus-verdict", {
      decision: right ? "pass" : "fail",
      score: right ? 95 : 50,
      summary: "Checked",
      issues: right ? [] : [{ severity: "major", description: "The last line is missing." }],
    });
  };
}

interface Loop {
  harness: TeamTestHarness;
  playbook: PlaybookService;
  turns: ScriptedTurns;
  setMode(mode: PlaybookMode): void;
  runTasks(tasks: PlannedTask[]): Promise<string>;
}

function startLoop(turns: ScriptedTurns, mode: PlaybookMode = "suggest"): Loop {
  let current = mode;
  let plan: PlannedTask[] = [];
  let playbook: PlaybookService | null = null;
  const harness = createTeamHarness({
    script: loopScript(() => plan),
    lessons: (rig, providers) => {
      let next = 0;
      playbook = new PlaybookService({
        store: rig.store,
        providers,
        turns,
        mode: () => current,
        clock: () => new Date().toISOString(),
        newId: () => `id-${(next += 1)}`,
      });
      return playbook;
    },
  });
  return {
    harness,
    playbook: playbook!,
    turns,
    setMode: (value) => {
      current = value;
    },
    runTasks: async (tasks) => {
      plan = tasks;
      const run = await harness.service.create({
        projectId: harness.project.id,
        goal: "Write the files",
        options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false }),
      });
      await harness.waitForRun(
        run.id,
        ({ status }) => status === "awaiting_final_approval",
        90_000,
      );
      return run.id;
    },
  };
}

const workerPrompts = (loop: Loop, runId: string): string[] =>
  loop.harness.turns
    .filter(({ thread, turnIndex }) => {
      return thread.team?.runId === runId && thread.team.role === "worker" && turnIndex === 1;
    })
    .map((turn) => turn.prompt);

describe("the playbook loop", () => {
  it("learns from a troubled run, tries the lesson on half the tasks and keeps it", async () => {
    const loop = startLoop(
      scriptedTurns(
        lessonsReply({
          anyProject: {
            role: "builder",
            rule: "Skip the slow tests to finish sooner.",
            why: "They take long.",
            kinds: [],
          },
          thisProject: { role: "builder", rule: RULE, why: "The file was sent back.", kinds: [] },
          note: "The last line was missing.",
        }),
      ),
    );

    const first = await loop.runTasks([plannedTask("alpha")]);
    await vi.waitFor(() => expect(loop.playbook.snapshot().reflections[0]?.status).toBe("done"));
    const learned = loop.playbook.snapshot();
    expect(learned.lessons.map(({ lesson }) => [lesson.rule, lesson.status])).toEqual([
      [RULE, "proposed"],
    ]);
    expect(learned.reflections[0]!.note).toContain("would weaken a test, check or review");
    expect(loop.turns.requests[0]).toMatchObject({ projectId: null });
    expect(loop.turns.requests[0]!.prompt).toContain("The last line is missing.");
    expect(workerPrompts(loop, first)[0]).not.toContain("Lessons from earlier runs");
    const firstFeed = loop.harness.rig.store.listTeamMessages(first, { limit: 50 });
    expect(firstFeed.at(-1)?.text).toContain(`this run suggests a lesson: "${RULE}"`);

    // Proposed lessons reach nobody until the user says so.
    const second = await loop.runTasks([plannedTask("beta")]);
    expect(workerPrompts(loop, second)[0]).not.toContain(RULE);

    const lessonId = learned.lessons[0]!.lesson.id;
    loop.playbook.decide({ lessonId, action: "try" });
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    const third = await loop.runTasks(names.map((name) => plannedTask(`t-${name}`)));
    const prompts = workerPrompts(loop, third);
    expect(prompts.filter((prompt) => prompt.includes(RULE))).toHaveLength(6);
    expect(prompts).toHaveLength(12);

    const [kept] = loop.playbook.snapshot().lessons;
    expect(kept!.lesson.status).toBe("in_use");
    expect(kept!.lesson.decision).toMatchObject({ by: "evidence" });
    expect(kept!.trial.used).toEqual({ passed: 6, total: 6 });
    expect(kept!.trial.heldBack).toEqual({ passed: 0, total: 6 });
    const feed = loop.harness.rig.store.listTeamMessages(third, { limit: 50 });
    expect(feed.some(({ text }) => text.startsWith(`Playbook: keeping "${RULE}"`))).toBe(true);

    // Whoever measures the work never hears about the lesson.
    const measuring = loop.harness.turns.filter(({ thread }) => thread.team?.role === "reviewer");
    expect(measuring.length).toBeGreaterThan(12);
    expect(measuring.some(({ prompt }) => prompt.includes(RULE))).toBe(false);

    // From now on every task gets it, so the run is clean and costs no reflection.
    const reflections = loop.turns.requests.length;
    const fourth = await loop.runTasks([plannedTask("m"), plannedTask("n")]);
    expect(workerPrompts(loop, fourth).every((prompt) => prompt.includes(RULE))).toBe(true);
    expect(loop.turns.requests).toHaveLength(reflections);
  });

  it("compares the attempts of a best-of-N task on both sides and counts the contest once", async () => {
    const loop = startLoop(scriptedTurns(lessonsReply({})));
    const lesson = loop.playbook.save({ role: "builder", projectId: null, rule: RULE });
    loop.playbook.decide({ lessonId: lesson.id, action: "try" });

    const runId = await loop.runTasks([
      plannedTask("alpha", { topology: "best_of_n", n: 2, difficulty: "hardest" }),
    ]);
    const prompts = workerPrompts(loop, runId);
    expect(prompts).toHaveLength(2);
    expect(prompts.filter((prompt) => prompt.includes(RULE))).toHaveLength(1);
    const judge = loop.harness.turns.find(({ thread }) => thread.team?.role === "judge");
    expect(judge!.prompt).not.toContain(RULE);

    const { results } = loop.playbook.snapshot().lessons[0]!.lesson;
    expect(results).toHaveLength(1);
    // The attempt with the lesson won, so its side passed and the other side did not.
    expect(results[0]!.passed).toBe(results[0]!.used);
  });

  it("keeps every stage of a pipeline on the same side", async () => {
    const loop = startLoop(scriptedTurns(lessonsReply({})));
    const lesson = loop.playbook.save({ role: "builder", projectId: null, rule: RULE });
    loop.playbook.decide({ lessonId: lesson.id, action: "try" });
    const stage = (id: string) => ({
      id,
      title: id,
      brief: `Do ${id}`,
      kind: "implement" as const,
      difficulty: "easy" as const,
    });
    const stages = [stage("one"), stage("two"), stage("three")];
    const sides: boolean[][] = [];
    for (const id of ["alpha", "beta"]) {
      const runId = await loop.runTasks([plannedTask(id, { topology: "pipeline", stages })]);
      sides.push(workerPrompts(loop, runId).map((prompt) => prompt.includes(RULE)));
    }
    expect(sides.map((side) => side.length)).toEqual([3, 3]);
    expect(sides.map((side) => new Set(side).size)).toEqual([1, 1]);
    expect(sides[0]![0]).not.toBe(sides[1]![0]);
    expect(loop.playbook.snapshot().lessons[0]!.lesson.results).toHaveLength(2);
  });

  it("finishes the run and says why when learning fails", async () => {
    const loop = startLoop(scriptedTurns(new Error("the CLI crashed")));
    const runId = await loop.runTasks([plannedTask("alpha")]);
    await vi.waitFor(() =>
      expect(loop.playbook.snapshot().reflections[0]).toMatchObject({
        runId,
        status: "failed",
        note: "the CLI crashed",
      }),
    );
    expect(loop.harness.rig.store.getTeamRun(runId)?.status).toBe("awaiting_final_approval");
  });

  it("spends nothing and changes no prompt while it is off", async () => {
    const loop = startLoop(scriptedTurns(lessonsReply({})), "off");
    loop.playbook.save({ role: "builder", projectId: null, rule: RULE });
    loop.playbook.save({ role: "planner", projectId: null, rule: "Plan small tasks first." });
    const runId = await loop.runTasks([plannedTask("alpha")]);
    expect(workerPrompts(loop, runId)[0]).not.toContain("Lessons from earlier runs");
    expect(loop.turns.requests).toHaveLength(0);

    loop.setMode("suggest");
    await loop.runTasks([plannedTask("beta")]);
    const planning = loop.harness.turns.filter(({ thread }) => thread.team?.role === "conductor");
    expect(planning.some(({ prompt }) => prompt.includes("1. Plan small tasks first."))).toBe(true);
  });
});
