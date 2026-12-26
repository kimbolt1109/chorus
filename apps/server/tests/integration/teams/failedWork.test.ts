import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamOptions, TeamRun, TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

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

const WAIT_MS = 150_000;
const PASS = { decision: "pass", score: 95, summary: "Fine", issues: [] };
const FAIL = {
  decision: "fail",
  score: 40,
  summary: "Wrong total",
  issues: [{ severity: "major", file: "alpha.txt", description: "The total is off by one" }],
};

const ALPHA = {
  id: "alpha",
  title: "Alpha",
  brief: "Write alpha.txt",
  dependsOn: [],
  area: ["alpha.txt"],
  kind: "implement",
  difficulty: "easy",
  topology: "solo",
  acceptance: ["alpha.txt exists"],
};

type Reply = string | TeamTurnOutcome;

function failed(message: string, retryable: boolean): TeamTurnOutcome {
  const failure = { class: "provider_error" as const, message, retryable };
  return { runId: "tr-failed", status: "failed", finalText: "", failure, tokens: null };
}

function result(): string {
  return fencedBlock("chorus-result", {
    summary: "Wrote alpha",
    filesChanged: ["alpha.txt"],
    checks: [],
    openQuestions: [],
  });
}

function write(turn: RecordedTurn, file: string, text = "alpha\n"): void {
  writeFileSync(join(turn.thread.worktree!.path, file), text);
}

interface Scripted {
  worker: (turn: RecordedTurn, call: number) => Reply;
  reviewer?: (turn: RecordedTurn) => Reply;
}

async function start(
  scripted: Scripted,
  options: Partial<TeamOptions> = {},
  checkRunner?: CheckCommandRunner,
) {
  const sleeps: number[] = [];
  let workerCalls = 0;
  const harness: TeamTestHarness = createTeamHarness({
    checkRunner,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    script: (turn) => {
      const role = turn.thread.team?.role;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
      }
      if (role === "reviewer") {
        return scripted.reviewer?.(turn) ?? fencedBlock("chorus-verdict", PASS);
      }
      workerCalls += 1;
      return scripted.worker(turn, workerCalls);
    },
  });
  const run: TeamRun = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, ...options }),
  });
  const task = (): TeamTask => harness.rig.store.listTeamTasks(run.id)[0]!;
  const turnsOf = (role: string) => harness.turns.filter((turn) => turn.thread.team?.role === role);
  const settle = () =>
    harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
  const escalate = () =>
    harness.waitForTask(run.id, "alpha", (t) => t.status === "escalated", WAIT_MS);
  const retry = () => harness.service.retryTask({ runId: run.id, taskId: task().id });
  return { harness, run, task, turnsOf, settle, escalate, retry, sleeps };
}

describe("a provider error marked retryable", () => {
  it("is tried once more after a backoff, with no user action", async () => {
    const run = await start({
      worker: (turn, call) => {
        if (call === 1) return failed("overloaded", true);
        write(turn, "alpha.txt");
        return result();
      },
    });

    await run.settle();

    expect(run.task().status).toBe("merged");
    expect(run.turnsOf("worker")).toHaveLength(2);
    expect(run.sleeps).toEqual([10_000]);
    const messages = run.harness.rig.store.listTeamMessages(run.run.id, { limit: 100 });
    expect(messages.map((message) => message.text).join("\n")).toContain("overloaded");
  });

  it("is not tried a third time", async () => {
    const run = await start({ worker: () => failed("overloaded", true) });

    const escalated = await run.escalate();

    expect(escalated.escalation).toContain("overloaded");
    expect(run.turnsOf("worker")).toHaveLength(2);
  });
});

describe("retrying a failed task", () => {
  it("keeps its branch and hands the new worker the review issues and the check's tail", async () => {
    let approve = false;
    const run = await start(
      {
        worker: (turn) => {
          write(turn, approve ? "second.txt" : "alpha.txt");
          return result();
        },
        reviewer: () => fencedBlock("chorus-verdict", approve ? PASS : FAIL),
      },
      { maxReviewRounds: 1, checkCommand: "pnpm test" },
      {
        run: async (_cwd, command) => ({
          command,
          passed: approve,
          exitCode: approve ? 0 : 1,
          tail: approve ? "ok" : "expected 2 received 3",
        }),
      },
    );
    await run.escalate();
    const branch = run.task().branch;

    approve = true;
    await run.retry();
    await run.settle();

    const retried = run.turnsOf("worker")[1]!;
    expect(retried.prompt).toContain("The total is off by one");
    expect(retried.prompt).toContain("expected 2 received 3");
    expect(retried.prompt).toContain("already in this folder");
    expect(retried.thread.worktree?.branch).toBe(branch);
    const merged = run.harness.rig.store.getTeamRun(run.run.id)!.integrationBranch!;
    const files = run.harness.repo.git("ls-tree", "-r", "--name-only", merged);
    expect(files).toContain("alpha.txt");
    expect(files).toContain("second.txt");
  });

  it("keeps the uncommitted work of a worker whose turn failed", async () => {
    let found: string | null = null;
    const run = await start({
      worker: (turn, call) => {
        if (call === 1) {
          write(turn, "partial.txt", "half done\n");
          return failed("ran out of context", false);
        }
        const file = join(turn.thread.worktree!.path, "partial.txt");
        found = existsSync(file) ? readFileSync(file, "utf8") : null;
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.escalate();
    const branch = run.task().branch;

    await run.retry();
    await run.settle();

    expect(found).toContain("half done");
    expect(run.turnsOf("worker")[1]!.prompt).toContain("ran out of context");
    expect(run.turnsOf("worker")[1]!.thread.worktree?.branch).toBe(branch);
  });
});

describe("a review round that lost one reviewer", () => {
  it("runs only that reviewer again", async () => {
    let lost = false;
    const run = await start({
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
      reviewer: (turn) => {
        if (turn.thread.profileId === "agy-main" && !lost) {
          lost = true;
          return failed("not signed in", false);
        }
        return fencedBlock("chorus-verdict", PASS);
      },
    });
    const escalated = await run.escalate();
    expect(escalated.escalation).toContain("1/2 verdicts");

    await run.retry();
    await run.settle();

    const reviewers = run.turnsOf("reviewer").map((turn) => turn.thread.profileId);
    expect(reviewers.sort()).toEqual(["agy-main", "agy-main", "codex-main"]);
    expect(run.turnsOf("worker")).toHaveLength(1);
    expect(run.task().status).toBe("merged");
    expect(run.task().verdicts).toHaveLength(2);
  });

  it("redoes the work when the retry carries a note", async () => {
    let lost = false;
    const run = await start({
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
      reviewer: () => {
        if (lost) return fencedBlock("chorus-verdict", PASS);
        lost = true;
        return failed("not signed in", false);
      },
    });
    await run.escalate();

    await run.harness.service.retryTask({
      runId: run.run.id,
      taskId: run.task().id,
      note: "Use tabs",
    });
    await run.settle();

    expect(run.turnsOf("worker")).toHaveLength(2);
    expect(run.turnsOf("reviewer")).toHaveLength(4);
  });
});
