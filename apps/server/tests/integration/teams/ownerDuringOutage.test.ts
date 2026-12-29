import type { Failure, PlannedTask, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_BYTES, MEMORY_RESERVE_BYTES } from "@/domain/teams/memoryCap.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { Gate } from "./panelRig.js";
import { AGY, CLAUDE, CODEX, routedTo } from "./quotaRig.js";
import { agents, ALPHA, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: WAIT_MS, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const OVERLOADED: Failure = {
  class: "provider_error",
  message: "overloaded",
  retryable: true,
  outage: true,
};

interface Scripted {
  plan?: Partial<PlannedTask>;
  options: Partial<TeamOptions>;
  /** The agent that is at work until the test lets it go. */
  busy?: string;
  /** Agents that memory has room for. */
  room?: number;
}

/** One task on which claude-main does not answer until the test says so. */
async function start({ plan, options, busy, room }: Scripted) {
  const gate = new Gate();
  let isOut = true;
  const harness = createTeamHarness({
    entries: agents(),
    ...(room === undefined
      ? {}
      : { memory: { freeBytes: () => MEMORY_RESERVE_BYTES + room * AGENT_MEMORY_BYTES } }),
    // From the third on, a wait lasts until the turn is taken away or the provider is back.
    sleep: async (ms, signal) => {
      const isOver = () => ms < 100_000 || !isOut || signal?.aborted === true;
      while (!isOver()) await new Promise((resolve) => setTimeout(resolve, 10));
    },
    script: async (turn) => {
      const { role } = turn.thread.team!;
      const { profileId } = turn.thread;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = [{ ...ALPHA, ...plan }];
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
      }
      if (profileId === CLAUDE.profileId && isOut) {
        const failure = OVERLOADED;
        return { runId: "tr-out", status: "failed", finalText: "", failure, tokens: null };
      }
      if (busy === `${role} ${profileId}`) await gate.pass(busy);
      if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
      if (role === "judge") {
        const verdict = { winner: "A", reasons: "r", synthesis: "", scores: [] };
        return fencedBlock("chorus-judge", verdict);
      }
      write(turn, "alpha.txt");
      return result();
    },
  });
  const { service, rig } = harness;
  const run = await service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({ requirePlanApproval: false, maxParallel: 3, ...options }),
  });
  const at = { runId: run.id, taskId: "alpha" };
  const waits = () => harness.waitForTask(run.id, "alpha", (t) => t.outage !== undefined, WAIT_MS);
  return {
    gate,
    harness,
    service,
    at,
    waits,
    task: () => rig.store.listTeamTasks(run.id)[0]!,
    othersAreBusy: async () => {
      await waits();
      await vi.waitFor(() => expect(gate.isWaiting(busy!)).toBe(true), WAIT_MS);
    },
    /** Asks again until the others are done: they still count while their work is looked at. */
    onceOthersAreDone: async (ask: () => Promise<unknown>) => {
      await waits();
      for (;;) {
        const refusal: unknown = await ask().then(
          () => null,
          (error: unknown) => error,
        );
        if (refusal === null) return;
        if (!String(refusal).includes("Another agent still works")) throw refusal;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    isBack: () => {
      isOut = false;
    },
    messages: () => rig.store.listTeamMessages(run.id, { limit: 100 }).map(({ text }) => text),
    settle: () => harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval"),
  };
}

const twoAttempts: Scripted = {
  plan: { topology: "best_of_n" },
  options: { reviewersPerTask: 0, routing: routedTo([CLAUDE, CODEX], { judges: [AGY] }) },
};

const twoReviewers: Scripted = {
  options: { reviewersPerTask: 2, routing: routedTo([AGY], { reviewers: [CLAUDE, CODEX] }) },
};

describe("what the owner asks of a task while one of its agents waits for a provider", () => {
  it("is refused at once while another attempt is at work, and ends nothing", async () => {
    const run = await start({ ...twoAttempts, busy: "worker codex-main" });
    await run.othersAreBusy();

    const began = Date.now();
    await expect(run.service.skipTask(run.at)).rejects.toThrow("Another agent still works");
    await expect(run.service.retryTask(run.at)).rejects.toThrow("Another agent still works");
    expect(Date.now() - began).toBeLessThan(5_000);
    expect(run.task()).toMatchObject({ status: "running", outage: { profileId: "claude-main" } });

    run.gate.releaseAll();
    run.isBack();
    await run.settle();
    expect(run.messages().join("\n")).toContain("Judge selected");
    expect(run.messages().join("\n")).not.toContain("Only attempt");
  });

  it("is refused at once while another reviewer is at work, and ends nothing", async () => {
    const run = await start({ ...twoReviewers, busy: "reviewer codex-main" });
    await run.othersAreBusy();

    await expect(run.service.skipTask(run.at)).rejects.toThrow("Another agent still works");
    run.gate.releaseAll();
    run.isBack();
    await run.settle();

    expect(run.task().verdicts).toHaveLength(2);
    expect(run.task().status).toBe("merged");
  });

  it("ends nothing when the account that the task is given to cannot take it", async () => {
    const run = await start({ options: { reviewersPerTask: 0, routing: routedTo([CLAUDE]) } });
    await run.waits();

    const assignee = { profileId: "nobody", model: "m" };
    await expect(run.service.assign({ ...run.at, assignee })).rejects.toThrow("nobody");

    expect(run.task()).toMatchObject({ status: "running", outage: { profileId: "claude-main" } });
  });

  it("skips it although another attempt is done and could go to review", async () => {
    const run = await start(twoAttempts);

    await run.onceOthersAreDone(() => run.service.skipTask(run.at));

    expect(run.task().status).toBe("skipped");
    expect(run.messages().join("\n")).toContain("Only attempt B completed");
  });

  it("goes on with the attempt that is done when the owner retries it", async () => {
    const run = await start(twoAttempts);

    await run.onceOthersAreDone(() => run.service.retryTask(run.at));
    await run.settle();

    expect(run.task()).toMatchObject({ status: "merged", assignee: CODEX });
  });

  it("skips it when its attempts run one after the other, without beginning the next", async () => {
    const run = await start({ ...twoAttempts, room: 1, busy: "worker codex-main" });
    await run.waits();

    await run.service.skipTask(run.at);

    expect(run.task().status).toBe("skipped");
    expect(run.gate.isWaiting("worker codex-main")).toBe(false);
    const folders = await run.harness.git.listWorktrees(run.harness.project.path);
    expect(folders.filter(({ path }) => path.includes("alpha-v"))).toEqual([]);
  });
});
