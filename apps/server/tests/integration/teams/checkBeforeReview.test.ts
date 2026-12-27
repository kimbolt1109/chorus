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
    // Two rounds, the base commit once after the first failure, then the integration check.
    expect(calls).toBe(4);
    expect(reviews[0]!.prompt).toContain("this failure is new");
  });

  it("does not show reviewers a failure that is gone when the check runs again", async () => {
    let calls = 0;
    const { harness, reviews, task } = await runOnce({
      run: async (_cwd, command) => {
        calls += 1;
        return calls === 1
          ? { command, passed: false, exitCode: 1, tail: "1 failed: port taken", durationMs: 900 }
          : { command, passed: true, exitCode: 0, tail: "all passed", durationMs: 900 };
      },
    });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.prompt).toContain("Check command `pnpm test` passed");
    expect(task.checks?.map(({ passed }) => passed)).toEqual([true]);
    // Twice before the review, then once on the merged work.
    expect(calls).toBe(3);
    const messages = harness.rig.store.listTeamMessages(task.runId, { limit: 100 });
    expect(messages.filter(({ text }) => text.includes("failed once, then passed"))).toHaveLength(
      1,
    );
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
    // Branches only: the copy the restore keeps is a checkpoint ref, not part of any branch.
    const committed = harness.repo.git("log", "--branches", "--name-only", "--pretty=format:");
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

  it("never commits what the integration check left behind", async () => {
    let integrationRuns = 0;
    const { harness } = await runOnce(
      {
        run: async (cwd, command) => {
          if (!cwd.endsWith("integration"))
            return { command, passed: true, exitCode: 0, tail: "ok" };
          integrationRuns += 1;
          writeFileSync(join(cwd, "coverage.out"), `run ${integrationRuns}\n`);
          return integrationRuns === 1
            ? { command, passed: false, exitCode: 1, tail: "1 failed" }
            : { command, passed: true, exitCode: 0, tail: "ok" };
        },
      },
      {},
      150_000,
    );
    expect(integrationRuns).toBe(2);
    const committed = harness.repo.git("log", "--branches", "--name-only", "--pretty=format:");
    expect(committed).toContain("alpha.txt");
    expect(committed).not.toContain("coverage.out");
  }, 200_000);

  it("keeps a copy of whatever it removes, and says where", async () => {
    const { harness } = await runOnce({
      run: async (cwd, command) => {
        // Stands in for an edit someone makes while the check runs.
        if (!cwd.endsWith("integration")) writeFileSync(join(cwd, "note.txt"), "keep me\n");
        return { command, passed: true, exitCode: 0, tail: "ok" };
      },
    });
    const runId = harness.turns[0]!.thread.team!.runId;
    const notes = harness.rig.store.listTeamMessages(runId, { limit: 100 }).map((m) => m.text);
    const note = notes.find((text) => text.includes("note.txt"));
    expect(note).toBeDefined();
    const commit = note!.match(/commit ([0-9a-f]{7,40})/)![1]!;
    expect(harness.repo.git("show", `${commit}:note.txt`)).toContain("keep me");
  });
});
