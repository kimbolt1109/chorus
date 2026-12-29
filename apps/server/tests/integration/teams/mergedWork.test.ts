import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PipelineStage, PlannedTask, TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { failed, PASS, WAIT_MS, type Reply } from "./retryRig.js";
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

const planned = (id: string, dependsOn: string[] = []): PlannedTask => ({
  id,
  title: `Title of ${id}`,
  brief: `Write ${id}.txt`,
  dependsOn,
  area: [`${id}.txt`],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: [`${id}.txt exists`],
});

/** A run whose workers write a file of their own and one nobody hears about. */
async function runOf(
  tasks: PlannedTask[],
  worker: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<Reply | null> | null = () =>
    null,
) {
  const harness: TeamTestHarness = createTeamHarness({
    script: async (turn) => {
      const { role, taskId } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
      }
      if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
      const own = await worker(turn, harness);
      if (own !== null) return own;
      const folder = turn.thread.worktree!.path;
      writeFileSync(join(folder, `${taskId}.txt`), "done\n");
      writeFileSync(join(folder, `${taskId}-extra.txt`), "done\n");
      return fencedBlock("chorus-result", {
        summary: `SUMMARY-${taskId}`,
        filesChanged: [`${taskId}.txt`],
        checks: [],
        openQuestions: [],
      });
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({ reviewersPerTask: 0, requirePlanApproval: false }),
  });
  const waitFor = (id: string, status: TeamTask["status"]) =>
    harness.waitForTask(run.id, id, (task) => task.status === status, WAIT_MS);
  const promptsOf = (id: string) =>
    harness.turns
      .filter(({ thread }) => thread.team?.role === "worker" && thread.team.taskId === id)
      .map(({ prompt }) => prompt);
  return { harness, run, waitFor, promptsOf };
}

const OTHERS = "The work of these other tasks is in your working directory too";

describe("what a worker is told of the work before it", () => {
  it("is the files its dependency changed, and a line for every other merged task", async () => {
    const tasks = [planned("a"), planned("b", ["a"]), planned("c", ["b"])];
    const { waitFor, promptsOf } = await runOf(tasks);
    await waitFor("c", "merged");

    const [a, b, c] = ["a", "b", "c"].map((id) => promptsOf(id)[0]!);
    expect(a).not.toContain(OTHERS);
    expect(b).toContain("SUMMARY-a\n  Files changed: a-extra.txt, a.txt\n");
    expect(b).not.toContain(OTHERS);
    expect(c).toContain("SUMMARY-b\n  Files changed: b-extra.txt, b.txt\n");
    expect(c).toContain(`${OTHERS}:\n- a (Title of a): a-extra.txt, a.txt\n`);
    expect(c).not.toContain("SUMMARY-a");
  });

  it("is in the prompt of every stage of a pipeline too", async () => {
    const stage = (id: string): PipelineStage => ({
      id,
      title: id,
      brief: `Do ${id}`,
      kind: "implement",
      difficulty: "easy",
    });
    const stages = [stage("draft"), stage("polish")];
    const piped = { ...planned("c", ["b"]), topology: "pipeline" as const, stages };
    const { waitFor, promptsOf } = await runOf([planned("a"), planned("b", ["a"]), piped]);
    await waitFor("c", "merged");

    const prompts = promptsOf("c");
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain("SUMMARY-b\n  Files changed: b-extra.txt, b.txt\n");
      expect(prompt).toContain(`${OTHERS}:\n- a (Title of a): a-extra.txt, a.txt\n`);
    }
  });

  it("leaves out a task that was skipped, or merged after the folder was made", async () => {
    let failures = 0;
    const tasks = [planned("late"), planned("skip"), planned("slow")];
    const { harness, run, waitFor, promptsOf } = await runOf(tasks, async (turn, rig) => {
      const { taskId, runId } = turn.thread.team!;
      const merged = (id: string) =>
        rig.waitForTask(runId, id, (task) => task.status === "merged", WAIT_MS);
      if (taskId === "skip") return failed("Broken");
      // Its folder is there before "late" is merged, and the retry goes on in it.
      if (taskId === "slow" && (failures += 1) === 1) {
        writeFileSync(join(turn.thread.worktree!.path, "slow.txt"), "half\n");
        await merged("late");
        return failed("Broken");
      }
      return null;
    });
    const skipped = await waitFor("skip", "escalated");
    await harness.service.skipTask({ runId: run.id, taskId: skipped.id });
    const slow = await waitFor("slow", "escalated");
    await harness.service.retryTask({ runId: run.id, taskId: slow.id });
    await waitFor("slow", "merged");

    const prompts = promptsOf("slow");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Its work is already in this folder");
    for (const prompt of prompts) expect(prompt).not.toContain(OTHERS);
  });
});
