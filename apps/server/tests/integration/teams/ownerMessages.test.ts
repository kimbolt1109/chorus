import type { TeamMessage } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { failed, PASS, result, startRun, WAIT_MS, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const SENT_BACK = {
  decision: "fail",
  score: 40,
  summary: "Not yet",
  issues: [{ severity: "major", description: "Handle the empty case" }],
};

const promptsWith = (turns: readonly RecordedTurn[], text: string): string[] =>
  turns.filter(({ prompt }) => prompt.includes(text)).map(({ thread }) => thread.title);

describe("what the owner tells a running team", () => {
  it("reaches the next prompt of every agent it is for, once each", async () => {
    let post: ((to: string, text: string) => Promise<unknown>) | null = null;
    let reviews = 0;
    const said = { all: "OWNER-ALL: use tabs", worker: "OWNER-WORKER: keep the old name" };
    let spoken: Promise<unknown> = Promise.resolve();
    const scripted = await startRun({
      options: { reviewersPerTask: 1 },
      worker: (turn, call) => {
        if (call === 1) {
          spoken = post!("all", said.all).then(() => post!(turn.thread.id, said.worker));
        }
        write(turn, "alpha.txt", `${call}\n`);
        return result();
      },
      reviewer: () => fencedBlock("chorus-verdict", (reviews += 1) === 1 ? SENT_BACK : PASS),
      prepare: (harness) => {
        post = (to, text) => {
          const runId = harness.rig.store.listTeamRuns({})[0]!.id;
          return harness.service.post({ runId, to, text });
        };
      },
    });
    await scripted.settle();
    await spoken;

    const { turns } = scripted.harness;
    // The plan and the first turn of the worker were sent before the owner said anything.
    expect(promptsWith(turns, said.all)).toEqual([
      "Reviewer R1: Alpha",
      "Worker: Alpha",
      "Reviewer R2: Alpha",
      "Conductor: Ship alpha",
    ]);
    expect(promptsWith(turns, said.worker)).toEqual([
      "Reviewer R1: Alpha",
      "Worker: Alpha",
      "Reviewer R2: Alpha",
    ]);
    const stored = scripted.harness.rig.store
      .listTeamMessages(scripted.run.id, { limit: 100 })
      .filter((message) => message.from.role === "user");
    expect(stored.map(({ text, deliveredTo }) => [text, deliveredTo?.length])).toEqual([
      [said.all, 4],
      [said.worker, 3],
    ]);
  });

  it("reaches the worker of a retry, but not twice in a repair turn", async () => {
    const scripted = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn, call) => {
        if (call === 1) return failed("Broken");
        if (call === 2) return "no block";
        write(turn, "alpha.txt");
        return result();
      },
    });
    await scripted.escalate();
    const { harness, run } = scripted;
    await harness.service.post({ runId: run.id, to: "all", text: "OWNER: use tabs" });
    await scripted.retry();
    await scripted.settle();

    const workers = scripted.turnsOf("worker");
    expect(workers.map(({ prompt }) => prompt.includes("OWNER: use tabs"))).toEqual([
      false,
      true,
      false,
    ]);
    // Uriel's own note about the retry is not an instruction to anyone.
    const others = [...scripted.turnsOf("conductor"), ...workers];
    expect(others.filter(({ prompt }) => prompt.includes("Retrying"))).toEqual([]);
  });

  it("is given again when the turn it was put into failed", async () => {
    const scripted = await startRun({
      options: { reviewersPerTask: 0, requirePlanApproval: true },
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
    });
    const { harness, run } = scripted;
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_plan_approval", WAIT_MS);
    await harness.service.post({ runId: run.id, to: "all", text: "OWNER: use tabs" });
    const waiting = (): TeamMessage =>
      harness.rig.store
        .listTeamMessages(run.id, { limit: 100 })
        .find((message) => message.text === "OWNER: use tabs")!;
    expect(waiting().deliveredTo).toEqual([]);

    const dead = harness.rebuildService(() => failed("No quota"));
    await dead.approvePlan({ runId: run.id });
    await scripted.escalate("No quota");
    expect(waiting().deliveredTo).toEqual([]);
  });

  it("is told at once to agents whose CLI can take it in the middle of a turn", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const scripted = await startRun({
      options: { reviewersPerTask: 0 },
      worker: async (turn) => {
        await held;
        write(turn, "alpha.txt");
        return result();
      },
    });
    const { harness, run } = scripted;
    const { activeThreadId } = await harness.waitForTask(
      run.id,
      "alpha",
      (task) => task.status === "running" && task.activeThreadId !== null,
      WAIT_MS,
    );
    harness.steerable.add(activeThreadId!);

    await harness.service.post({ runId: run.id, to: "all", text: "OWNER: use tabs" });
    await vi.waitFor(() => expect(harness.steered).toHaveLength(1), { timeout: 10_000 });
    release();
    await scripted.settle();

    expect(harness.steered[0]).toMatchObject({ threadId: activeThreadId });
    expect(harness.steered[0]!.text).toContain("OWNER: use tabs");
    // The worker has it, so only the conductor is given it in a prompt.
    expect(promptsWith(harness.turns, "OWNER: use tabs")).toEqual(["Conductor: Ship alpha"]);
  });

  it("is no instruction when it is a note to oneself", async () => {
    const scripted = await startRun({
      options: { reviewersPerTask: 0 },
      worker: (turn) => {
        write(turn, "alpha.txt");
        return result();
      },
    });
    await scripted.harness.service.post({ runId: scripted.run.id, to: "user", text: "NOTE" });
    await scripted.settle();
    expect(promptsWith(scripted.harness.turns, "NOTE")).toEqual([]);
    const [note] = scripted.harness.rig.store
      .listTeamMessages(scripted.run.id, { limit: 100 })
      .filter((message) => message.text === "NOTE");
    expect(note!.deliveredTo).toBeUndefined();
  });
});
