import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner, HandoffTicket } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const PASS = { decision: "pass", score: 95, summary: "Met", issues: [] };
const FAIL = {
  decision: "fail",
  score: 40,
  summary: "The check fails",
  issues: [{ severity: "major", description: "The check fails" }],
};

/** One task whose worker always claims that the check passed. */
function script(turn: RecordedTurn): string {
  const role = turn.thread.team?.role;
  if (role === "conductor") {
    if (turn.prompt.includes("Write the summary")) return "Done.";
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
  if (role === "worker") {
    writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), `draft ${turn.turnIndex}\n`);
    return fencedBlock("chorus-result", {
      summary: "Wrote alpha",
      filesChanged: ["alpha.txt"],
      checks: [{ command: "pnpm test", passed: true }],
      openQuestions: [],
    });
  }
  return fencedBlock("chorus-verdict", turn.prompt.includes("FAILED") ? FAIL : PASS);
}

async function runOnce(
  checkRunner: CheckCommandRunner,
  options: Partial<TeamOptions> = {},
  waitMs?: number,
) {
  const violations: string[][] = [];
  const harness = createTeamHarness({
    script,
    checkCommand: "pnpm test",
    checkRunner,
    handoffs: {
      open: (request): HandoffTicket => ({
        complete: async (touchedPaths) => {
          if (request.writeBoundary.mode === "read_only")
            violations.push([...(await touchedPaths())]);
        },
      }),
    },
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false, ...options }),
  });
  await harness.waitForRun(run.id, ({ status }) => status === "awaiting_final_approval", waitMs);
  const reviews = harness.turns.filter((turn) => turn.thread.team?.role === "reviewer");
  const task = harness.rig.store.listTeamTasks(run.id)[0]!;
  return { harness, reviews, task, violations };
}

describe("the check before a review", () => {
  it("shows reviewers the real result, not the worker's claim, and checks again after a fix", async () => {
    let calls = 0;
    const { reviews, task } = await runOnce({
      run: async (_cwd, command) => {
        calls += 1;
        return calls === 1
          ? { command, passed: false, exitCode: 1, tail: "1 failed: alpha is a draft" }
          : { command, passed: true, exitCode: 0, tail: "all passed" };
      },
    });
    expect(reviews).toHaveLength(2);
    expect(reviews[0]!.prompt).toContain("Check command `pnpm test` FAILED");
    expect(reviews[0]!.prompt).toContain("1 failed: alpha is a draft");
    expect(reviews[1]!.prompt).toContain("Check command `pnpm test` passed");
    expect(task.checks?.map(({ round, passed }) => [round, passed])).toEqual([
      [1, false],
      [2, true],
    ]);
    // Two rounds, then the integration check.
    expect(calls).toBe(3);
  });

  it("does not blame a reviewer for files the check left behind", async () => {
    const { violations } = await runOnce({
      run: async (cwd, command) => {
        writeFileSync(join(cwd, "coverage.out"), "42%\n");
        return { command, passed: true, exitCode: 0, tail: "ok" };
      },
    });
    expect(violations).toEqual([[]]);
  });

  it("never commits what the check left behind", async () => {
    let calls = 0;
    const checkRunner: CheckCommandRunner = {
      run: async (cwd, command) => {
        calls += 1;
        writeFileSync(join(cwd, "coverage.out"), `run ${calls}\n`);
        return calls === 1
          ? { command, passed: false, exitCode: 1, tail: "1 failed" }
          : { command, passed: true, exitCode: 0, tail: "ok" };
      },
    };
    // Two review rounds of real git work: give a loaded machine time.
    const { harness } = await runOnce(checkRunner, {}, 150_000);
    const committed = harness.repo.git("log", "--all", "--name-only", "--pretty=format:");
    expect(committed).toContain("alpha.txt");
    expect(committed).not.toContain("coverage.out");
  }, 200_000);

  it("reviews without a check result when the check itself cannot run", async () => {
    let calls = 0;
    const { reviews, task } = await runOnce({
      run: async (_cwd, command) => {
        calls += 1;
        if (calls === 1) throw new Error("spawn failed");
        return { command, passed: true, exitCode: 0, tail: "ok" };
      },
    });
    expect(reviews[0]!.prompt).not.toContain("Check command `");
    expect(task.checks).toBeUndefined();
    expect(task.status).toBe("merged");
  });

  it("stays out of the way when the run turns it off", async () => {
    const run = vi.fn<CheckCommandRunner["run"]>(async (_cwd, command) => ({
      command,
      passed: true,
      exitCode: 0,
      tail: "ok",
    }));
    const { reviews } = await runOnce({ run }, { checkBeforeReview: false });
    expect(run).toHaveBeenCalledTimes(1);
    expect(reviews[0]!.prompt).not.toContain("Check command `");
  });
});
