import type { Failure, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TeamTurnOutcome } from "@/domain/threads/threadPorts.js";

import { routedTo } from "./quotaRig.js";
import { ALPHA, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TurnScript,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: WAIT_MS });

afterEach(cleanupTeamHarnesses);

const MINUTE = 60_000;
const BETA = { ...ALPHA, id: "beta", title: "Beta", brief: "Write beta.txt", area: ["beta.txt"] };

const OVERLOADED: Failure = {
  class: "provider_error",
  message: "overloaded",
  retryable: true,
  outage: true,
};
const CRASHED: Failure = {
  class: "transport_error",
  message: "Claude CLI exited (code 1)",
  retryable: true,
};

function out(failure: Failure): TeamTurnOutcome {
  return { runId: "tr-out", status: "failed", finalText: "", failure, tokens: null };
}

/** Waits of a minute and more last until the test lets them end; `isOut` says who does not answer. */
async function start(
  tasks: object[],
  isOut: (turn: RecordedTurn) => boolean | Promise<boolean>,
  options: Partial<TeamOptions> = {},
  failure = OVERLOADED,
) {
  const waits: number[] = [];
  const held: Array<() => void> = [];
  const script: TurnScript = async (turn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
    }
    if (await isOut(turn)) return out(failure);
    if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
    write(turn, `${turn.thread.title.replace(/^.*: /, "").toLowerCase()}.txt`);
    return result();
  };
  const harness = createTeamHarness({
    sleep: (ms, signal) => {
      waits.push(ms);
      if (ms < 30_000) return Promise.resolve();
      return new Promise((resolve) => {
        held.push(resolve);
        signal?.addEventListener("abort", () => resolve());
      });
    },
    script,
  });
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      maxParallel: 4,
      reviewersPerTask: 1,
      ...options,
    }),
  });
  const task = (id: string) =>
    harness.rig.store.listTeamTasks(run.id).find(({ planned }) => planned.id === id)!;
  return {
    harness,
    script,
    run,
    task,
    waits,
    /** Ends the wait everybody is in now. */
    isWaiting: () => held.length > 0,
    endWait: () => held.splice(0).forEach((end) => end()),
    turnsOf: (title: string) =>
      harness.turns.filter(({ thread }) => thread.title === `Worker: ${title}`),
    messages: () =>
      harness.rig.store.listTeamMessages(run.id, { limit: 100 }).map(({ text }) => text),
    waitsLong: () => harness.waitForTask(run.id, "alpha", (t) => t.outage !== undefined, WAIT_MS),
    settle: () =>
      harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS),
  };
}

const until = async (isTrue: () => boolean): Promise<void> => {
  const end = Date.now() + WAIT_MS;
  while (!isTrue()) {
    if (Date.now() > end) throw new Error("it did not happen");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const isWorker = (turn: RecordedTurn) => turn.thread.team?.role === "worker";

describe("a team run whose provider does not answer", () => {
  it("goes on by itself when the provider is back, and tells the owner once", async () => {
    let isBack = false;
    const run = await start([ALPHA], (turn) => isWorker(turn) && !isBack);
    await until(() => run.waits.length === 2);
    run.endWait();
    const waiting = await run.waitsLong();
    expect(waiting.status).toBe("running");
    expect(waiting.outage?.profileId).toBe(waiting.assignee?.profileId);
    run.endWait();
    await until(() => run.waits.length === 4);
    isBack = true;
    run.endWait();
    await run.settle();

    expect(run.task("alpha")).toMatchObject({ status: "merged", escalation: null });
    expect(run.task("alpha").outage).toBeUndefined();
    const planned = [10_000, MINUTE, 5 * MINUTE, 5 * MINUTE];
    expect(run.waits).toHaveLength(planned.length);
    for (const [index, wait] of run.waits.entries()) {
      expect(Math.abs(wait / planned[index]! - 1)).toBeLessThanOrEqual(0.2);
    }
    const told = run.messages().filter((text) => text.includes("is unavailable"));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/tried again at .*another account, skip it, or stop the run/);
    expect(run.messages().some((text) => text.includes("answers again"))).toBe(true);
  });

  it("gives other work the free place, on another account", async () => {
    let isBack = false;
    const run = await start(
      [ALPHA, BETA],
      (turn) => turn.thread.title === "Worker: Alpha" && !isBack,
      { maxParallel: 1 },
    );
    await run.harness.waitForTask(run.run.id, "beta", (t) => t.status === "merged", WAIT_MS);

    const alpha = run.task("alpha");
    expect(alpha.status).toBe("running");
    const [first] = run.turnsOf("Beta");
    expect(first?.thread.profileId).not.toBe(alpha.assignee?.profileId);
    expect(run.harness.restedThreads).toContain(alpha.activeThreadId);
    isBack = true;
    run.endWait();
    await run.settle();
    expect(run.task("alpha").status).toBe("merged");
  });

  it("does not hold up the account for one turn that fails while others are answered", async () => {
    const gamma = {
      ...BETA,
      id: "gamma",
      title: "Gamma",
      area: ["gamma.txt"],
      dependsOn: ["beta"],
    };
    let isBack = false;
    let failures = 0;
    const run = await start(
      [ALPHA, BETA, gamma],
      async ({ thread: { title } }) => {
        // Only an answer after the failure shows that the account works.
        if (title === "Worker: Beta") await until(() => failures > 0);
        if (title !== "Worker: Alpha" || isBack) return false;
        failures += 1;
        return true;
      },
      { routing: routedTo([CLAUDE_REF], { reviewers: [CODEX_REF] }) },
    );
    // Beta may stand in line behind Alpha until its first try.
    await until(() => {
      run.endWait();
      return run.turnsOf("Beta").length > 0;
    });
    await run.harness.waitForTask(run.run.id, "gamma", (t) => t.status === "merged", WAIT_MS);
    expect(run.turnsOf("Gamma")[0]?.thread.profileId).toBe(run.task("alpha").assignee?.profileId);
    expect(run.task("alpha").status).toBe("running");

    for (let tries = 0; tries < 5; tries += 1) {
      const count = run.waits.length;
      await until(() => run.isWaiting());
      run.endWait();
      await until(() => run.waits.length > count);
    }
    const told = run.messages().filter((text) => text.includes("tried again at"));
    expect(told.length).toBeLessThanOrEqual(2);
    expect(
      told.filter((text) => text.includes('answers others, but not "Worker: Alpha"')),
    ).toHaveLength(1);
    isBack = true;
    run.endWait();
    await run.settle();
    expect(run.task("alpha").status).toBe("merged");
  });

  it("goes on with other work on the only account when one agent stops at every start", async () => {
    const run = await start(
      [ALPHA, BETA],
      (turn) => turn.thread.title === "Worker: Alpha",
      { maxParallel: 1, routing: routedTo([CLAUDE_REF], { reviewers: [CODEX_REF] }) },
      CRASHED,
    );
    await run.harness.waitForTask(run.run.id, "beta", (t) => t.status === "merged", WAIT_MS);
    expect(run.task("alpha").status).toBe("running");
    expect(run.turnsOf("Beta")[0]?.thread.profileId).toBe(run.task("alpha").assignee?.profileId);

    await until(() => {
      run.endWait();
      return run.task("alpha").status === "escalated";
    });
    const planned = [10_000, MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE];
    expect(run.waits.map((wait, index) => Math.round(wait / planned[index]!))).toEqual(
      planned.map(() => 1),
    );
    expect(run.turnsOf("Alpha")).toHaveLength(planned.length + 1);
    const told = run.messages().filter((text) => text.includes("half an hour"));
    expect(told).toHaveLength(1);
    expect(run.messages().some((text) => text.includes("is unavailable"))).toBe(false);
  });

  it("lets the owner have the waiting task done elsewhere at once", async () => {
    let dead = "";
    const run = await start([ALPHA], (turn) => {
      if (isWorker(turn)) dead ||= turn.thread.profileId;
      return turn.thread.profileId === dead;
    });
    await until(() => run.waits.length === 2);
    run.endWait();
    await run.waitsLong();
    await run.harness.service.retryTask({ runId: run.run.id, taskId: run.task("alpha").id });
    await run.settle();

    expect(run.task("alpha").status).toBe("merged");
    expect(run.task("alpha").assignee?.profileId).not.toBe(dead);
  });

  it("forgets the wait when Uriel starts again after a crash, and does the work", async () => {
    let isBack = false;
    const run = await start([ALPHA], (turn) => isWorker(turn) && !isBack);
    await until(() => run.waits.length === 2);
    run.endWait();
    const waiting = await run.waitsLong();
    await run.harness.service.shutdown();
    expect(run.task("alpha").status).toBe("running");
    const { store } = run.harness.rig;
    store.transaction((tx) => tx.putTeamTask({ ...run.task("alpha"), outage: waiting.outage }));

    isBack = true;
    run.harness.rebuildService(run.script).recoverOnStartup();
    await run.settle();
    expect(run.task("alpha").status).toBe("merged");
    expect(run.task("alpha").outage).toBeUndefined();
  });

  it("lets the owner skip the waiting task, or stop the run", async () => {
    const skipped = await start([ALPHA, BETA], (turn) => turn.thread.title === "Worker: Alpha");
    await until(() => skipped.waits.length === 2);
    skipped.endWait();
    await skipped.waitsLong();
    const { runId, id: taskId } = skipped.task("alpha");
    await skipped.harness.service.skipTask({ runId, taskId });
    // Beta may stand in the same line; the next try is then its own.
    skipped.endWait();
    await skipped.settle();
    expect(skipped.task("alpha").status).toBe("skipped");

    const stopped = await start([ALPHA], isWorker);
    await until(() => stopped.waits.length === 2);
    await stopped.harness.service.cancel({ runId: stopped.run.id });
    expect(stopped.task("alpha").status).toBe("cancelled");
  });
});
