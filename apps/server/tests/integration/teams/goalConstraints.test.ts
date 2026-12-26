import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlannedTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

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

const CONSTRAINT = "Never write to queue.db.";
const GOAL = `Write alpha.\n\nRules:\n- ${CONSTRAINT}`;

const TASK: PlannedTask = {
  id: "alpha",
  title: "alpha",
  brief: "Write alpha.txt",
  dependsOn: [],
  area: ["alpha.txt"],
  kind: "implement",
  difficulty: "hardest",
  topology: "best_of_n",
  n: 2,
  acceptance: ["alpha.txt exists"],
};

/** Two attempts, a judge, then one failed review so that a fix prompt is sent. */
function script() {
  let reviews = 0;
  return (turn: RecordedTurn): string => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "One file.", risks: [], tasks: [TASK] });
    }
    if (role === "judge") {
      const first = /Valid labels for "winner": (\w)/.exec(turn.prompt)?.[1] ?? "A";
      return fencedBlock("chorus-judge", { winner: first, reasons: "Best", synthesis: "" });
    }
    if (role === "reviewer") {
      reviews += 1;
      return fencedBlock("chorus-verdict", {
        decision: reviews > 1 ? "pass" : "fail",
        score: reviews > 1 ? 95 : 40,
        summary: "Checked",
        issues: reviews > 1 ? [] : [{ severity: "major", description: "Not enough." }],
      });
    }
    writeFileSync(
      join(turn.thread.worktree!.path, "alpha.txt"),
      `${turn.thread.title}, turn ${turn.turnIndex}\n`,
    );
    return fencedBlock("chorus-result", {
      summary: "Wrote alpha.",
      filesChanged: ["alpha.txt"],
      checks: [],
      openQuestions: [],
    });
  };
}

describe("a limit written in the run's goal", () => {
  it("reaches the worker, the judge, the reviewer and the fix turn word for word", async () => {
    const harness = createTeamHarness({ script: script() });
    const created = await harness.service.create({
      projectId: harness.project.id,
      goal: GOAL,
      options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false }),
    });
    await harness.waitForRun(
      created.id,
      ({ status }) => status === "awaiting_final_approval",
      150_000,
    );

    const turnsOf = (role: string) =>
      harness.turns.filter((turn) => turn.thread.team?.role === role);
    const workers = turnsOf("worker");
    const fixes = workers.filter((turn) => turn.turnIndex === 2);
    expect(fixes).toHaveLength(1);
    expect(workers).toHaveLength(3);
    expect(turnsOf("judge")).toHaveLength(1);
    expect(turnsOf("reviewer")).toHaveLength(2);

    for (const turn of [...workers, ...turnsOf("judge"), ...turnsOf("reviewer")]) {
      expect(turn.prompt, turn.thread.title).toContain(GOAL);
      expect(turn.prompt.split(CONSTRAINT), turn.thread.title).toHaveLength(2);
    }
    expect(fixes[0]!.prompt).toContain("Task alpha: alpha");
    expect(fixes[0]!.prompt).toContain("1. alpha.txt exists");
  });
});
