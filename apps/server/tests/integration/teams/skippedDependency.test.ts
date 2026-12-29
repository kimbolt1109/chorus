import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  brief: `Write ${id}.txt`,
  dependsOn,
  area: [`${id}.txt`],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: [`${id}.txt exists`],
});

/** The first task's worker gives up, so the user skips it and the second task starts anyway. */
function script(turn: RecordedTurn): string {
  const role = turn.thread.team?.role;
  if (role === "conductor") {
    if (turn.prompt.includes("Write the summary")) return "Done.";
    const tasks = [task("alpha"), task("beta", ["alpha"])];
    return fencedBlock("chorus-plan", { summary: "Two tasks", risks: [], tasks });
  }
  if (role === "worker") {
    if (turn.thread.team?.taskId === "alpha") return "I could not do it.";
    writeFileSync(join(turn.thread.worktree!.path, "beta.txt"), "beta\n");
    return fencedBlock("chorus-result", {
      summary: "Wrote beta",
      filesChanged: ["beta.txt"],
      checks: [],
      openQuestions: [],
    });
  }
  return fencedBlock("chorus-verdict", { decision: "pass", score: 95, summary: "Ok", issues: [] });
}

describe("a skipped dependency", () => {
  it("is not described to the next worker as finished and merged", async () => {
    const harness = createTeamHarness({ script });
    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "Write both files",
      options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false }),
    });
    await harness.waitForTask(run.id, "alpha", ({ status }) => status === "escalated", 150_000);
    await harness.service.skipTask({ runId: run.id, taskId: "alpha" });
    await harness.waitForTask(run.id, "beta", ({ status }) => status === "merged", 250_000);
    const worker = harness.turns.find(
      (turn) => turn.thread.team?.role === "worker" && turn.thread.team.taskId === "beta",
    );
    expect(worker?.prompt).toContain("were skipped");
    expect(worker?.prompt).not.toContain("merged into your working directory");
  });
});
