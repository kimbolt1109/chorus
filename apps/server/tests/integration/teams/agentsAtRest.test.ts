import type { TeamRun } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, failed, result, startRun, WAIT_MS, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type TeamTestHarness } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

let harness: TeamTestHarness;
const prepare = (created: TeamTestHarness): void => {
  harness = created;
};

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const REJECT = fencedBlock("chorus-verdict", {
  decision: "fail",
  score: 20,
  summary: "Not done",
  issues: [{ severity: "blocker", description: "Wrong text" }],
});
const PASS = fencedBlock("chorus-verdict", {
  decision: "pass",
  score: 95,
  summary: "Fine",
  issues: [],
});

describe("agents of a run that wait for something else", () => {
  it("hold no session while the plan or the result waits for the owner", async () => {
    const { run } = await startRun({
      prepare,
      options: { requirePlanApproval: true, reviewersPerTask: 1 },
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
    });
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_plan_approval", WAIT_MS);
    await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));

    await harness.service.approvePlan({ runId: run.id });
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
    await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));
  });

  it("hold no session while the reviewers look at a fix", async () => {
    let atSecondReview: string[] = [];
    const { task, settle } = await startRun({
      prepare,
      options: { reviewersPerTask: 1 },
      worker: (turn, call) => {
        write(turn, "alpha.txt", `version ${call}\n`);
        return result();
      },
      reviewer: (turn) => {
        if (turn.thread.title.startsWith("Reviewer R1")) return REJECT;
        atSecondReview = harness.idleSessions();
        return PASS;
      },
    });
    await settle();
    expect(atSecondReview).toEqual([]);
    expect(task().reviewRound).toBe(2);
  });

  it("hold no session when their task has failed and waits for the owner", async () => {
    const { escalate } = await startRun({
      prepare,
      options: { reviewersPerTask: 1 },
      worker: () => failed("The model said no"),
    });
    await escalate("The model said no");
    await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));
  });

  it("hold no session while the reviewers look at a finished pipeline", async () => {
    let atReview: string[] = ["not reviewed"];
    const stage = { brief: "Write", kind: "implement", difficulty: "easy" };
    const rig = await startRun({
      prepare,
      options: { reviewersPerTask: 1 },
      plan: {
        ...ALPHA,
        topology: "pipeline",
        stages: [
          { ...stage, id: "one", title: "One" },
          { ...stage, id: "two", title: "Two" },
        ],
      },
      worker: (turn, call) => {
        write(turn, "alpha.txt", `stage ${call}\n`);
        return result();
      },
      reviewer: () => {
        atReview = harness.idleSessions();
        return PASS;
      },
    });
    await rig.settle();
    expect(atReview).toEqual([]);
  });

  it("keep the session when a new plan is asked for the moment there is one", async () => {
    const restsBeforePlanning: number[] = [];
    const { run } = await startRun({
      prepare,
      options: { requirePlanApproval: true, reviewersPerTask: 0 },
      onPlanning: ({ thread }) => {
        restsBeforePlanning.push(harness.restedThreads.length);
        if (restsBeforePlanning.length > 1) return;
        const { runId } = thread.team!;
        const unsubscribe = harness.rig.hub.subscribe(`team:${runId}`, null, {
          send: () => {
            if (harness.rig.store.getTeamRun(runId)?.status !== "awaiting_plan_approval") return;
            unsubscribe();
            void harness.service.rejectPlan({ runId, feedback: "Smaller, please" });
          },
        });
      },
      worker: () => result(),
    });
    const isReplanned = (r: TeamRun) =>
      r.status === "awaiting_plan_approval" && restsBeforePlanning.length === 2;
    await harness.waitForRun(run.id, isReplanned, WAIT_MS);
    expect(restsBeforePlanning).toEqual([0, 0]);
    await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));
  });

  it("stay awake after a question when they were awake before it", async () => {
    let restedByQuestion: string[] = ["not asked"];
    const rig = await startRun({
      prepare,
      options: { reviewersPerTask: 0 },
      worker: async (turn) => {
        write(turn, "alpha.txt");
        const { runTeamTurn } = harness.threads;
        const conductor = harness.createdThreads.find((t) => t.team?.role === "conductor")!;
        // As after a message the owner wrote to it.
        await runTeamTurn(conductor.id, { text: "Are you there?", attachments: [] });
        const before = harness.restedThreads.length;
        await harness.bridge.handleToolCall(turn.mcpToken!, "ask_agent", {
          targetThreadId: conductor.id,
          question: "Which port?",
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        restedByQuestion = harness.restedThreads.slice(before);
        return result();
      },
    });
    await rig.settle();
    expect(restedByQuestion).toEqual([]);
  });

  it("go back to rest once they have answered a question that woke them", async () => {
    let answered = "";
    const rig = await startRun({
      prepare,
      options: { reviewersPerTask: 0 },
      worker: async (turn) => {
        write(turn, "alpha.txt");
        await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));
        const conductor = harness.createdThreads.find((t) => t.team?.role === "conductor")!;
        const reply = await harness.bridge.handleToolCall(turn.mcpToken!, "ask_agent", {
          targetThreadId: conductor.id,
          question: "Which port?",
        });
        answered = reply.content[0]?.text ?? "";
        await vi.waitFor(() => expect(harness.idleSessions()).toEqual([]));
        return result();
      },
    });
    await rig.settle();
    expect(answered).not.toBe("");
    expect(rig.task().status).toBe("merged");
  });
});
