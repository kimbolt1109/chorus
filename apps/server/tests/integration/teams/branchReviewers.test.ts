import type { ModelRef } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, failed, result, startRun, write } from "./retryRig.js";
import { AGY_REF, CODEX_REF, cleanupTeamHarnesses, defaultTeamOptions } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

type Run = Awaited<ReturnType<typeof startRun>>;

const SHARED = "wrote part of";

/** Fails the task, hands it to `assignee` and retries it. */
async function reassign(run: Run, assignee: ModelRef): Promise<void> {
  await run.harness.service.assign({ runId: run.run.id, taskId: run.task().id, assignee });
  await run.retry();
}

function reviewersOf(run: Run): string[] {
  return run.turnsOf("reviewer").map((turn) => turn.thread.profileId!);
}

describe("reviewing a branch that more than one provider wrote", () => {
  it("asks only the provider that wrote none of it", async () => {
    const run = await startRun({
      worker: (turn, call) => {
        write(turn, `part${call}.txt`);
        return call === 1 ? failed("ran out of context") : result();
      },
    });
    await run.escalate();

    await reassign(run, CODEX_REF);
    await run.settle();

    expect(reviewersOf(run)).toEqual(["agy-main"]);
    expect(run.messages()).not.toContain(SHARED);
  });

  it("does not count a provider whose attempt changed nothing", async () => {
    const run = await startRun({
      worker: (turn, call) => {
        if (call === 1) return failed("not signed in");
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.escalate();

    await reassign(run, CODEX_REF);
    await run.settle();

    expect(reviewersOf(run).sort()).toEqual(["agy-main", "claude-main"]);
    expect(run.messages()).not.toContain(SHARED);
  });

  it("falls back to one that wrote part of it, and says so, when no other is left", async () => {
    const run = await startRun({
      worker: (turn, call) => {
        write(turn, `part${call}.txt`);
        return call < 3 ? failed("ran out of context") : result();
      },
    });
    await run.escalate("ran out of context");
    await reassign(run, CODEX_REF);
    await run.harness.waitForTask(
      run.run.id,
      "alpha",
      (task) => task.status === "escalated" && run.turnsOf("worker").length === 2,
      150_000,
    );

    await reassign(run, AGY_REF);
    await run.settle();

    expect(reviewersOf(run).sort()).toEqual(["claude-main", "codex-main"]);
    expect(run.messages()).toContain(SHARED);
  });

  it("leaves out an earlier stage's provider in a pipeline", async () => {
    const stage = (id: string, difficulty: string) => ({
      id,
      title: id,
      brief: `Write ${id}.txt`,
      kind: "implement",
      difficulty,
      acceptance: [`${id}.txt exists`],
    });
    const { routing } = defaultTeamOptions();
    const run = await startRun({
      plan: {
        ...ALPHA,
        topology: "pipeline",
        stages: [stage("draft", "easy"), stage("finish", "medium")],
      },
      options: { routing: { ...routing, medium: [CODEX_REF] } },
      worker: (turn, call) => {
        write(turn, `part${call}.txt`);
        return result();
      },
    });

    await run.settle();

    expect(run.turnsOf("worker").map((turn) => turn.thread.profileId)).toEqual([
      "claude-main",
      "codex-main",
    ]);
    expect(reviewersOf(run)).toEqual(["agy-main"]);
  });
});
