import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { REJECT, startPanelRun } from "./panelRig.js";
import { failed, PASS, WAIT_MS } from "./retryRig.js";
import { cleanupTeamHarnesses, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const labelOf = ({ thread, turnIndex }: RecordedTurn): string =>
  `${turnIndex > 1 ? "fix" : "work"} ${thread.team!.taskId}`;
/** Rejects the first round of the first task and passes everything else. */
const rejectOnce = ({ thread }: RecordedTurn): object =>
  thread.team!.taskId === "one" && thread.title.startsWith("Reviewer R1") ? REJECT : PASS;

describe("the slot of a reviewer who is done", () => {
  it("goes to the fix of the work it rejected, not to a new task", async () => {
    const order: string[] = [];
    const rig = await startPanelRun({
      tasks: ["one", "two"],
      options: { maxParallel: 1, reviewersPerTask: 1 },
      onWorker: (turn) => {
        order.push(labelOf(turn));
      },
      onReviewer: () => undefined,
      verdict: rejectOnce,
    });
    await rig.settle();
    expect(order).toEqual(["work one", "fix one", "work two"]);
  });

  it("goes to the fix as well when the folder is still being looked at for the reviewer before", async () => {
    const order: string[] = [];
    let looks = 0;
    let letFinish = (): void => undefined;
    const bothAtWork = new Promise<void>((resolve) => (letFinish = resolve));
    const rig = await startPanelRun({
      tasks: [
        "zero",
        "one",
        { id: "two", dependsOn: ["zero"] },
        { id: "three", dependsOn: ["zero"] },
      ],
      options: { maxParallel: 2 },
      handoffs: {
        open: ({ objective }) => ({
          complete: async () => {
            if (!objective.startsWith("Review round 1")) return;
            looks += 1;
            if (looks === 1) await pause(3_000);
          },
        }),
      },
      onWorker: async (turn) => {
        const { taskId } = turn.thread.team!;
        if (taskId === "zero") return failed("The model said no");
        order.push(labelOf(turn));
        if (taskId !== "one") await pause(6_000);
        return undefined;
      },
      onReviewer: () => bothAtWork,
      verdict: rejectOnce,
    });
    // Two tasks wait for the first, so both slots are the reviewers' until the owner skips it.
    await vi.waitFor(() => expect(rig.seen.reviewers).toHaveLength(2), { timeout: WAIT_MS });
    await rig.harness.waitForTask(rig.run.id, "zero", (t) => t.status === "escalated", WAIT_MS);
    await rig.harness.service.skipTask({ runId: rig.run.id, taskId: "zero" });
    letFinish();
    await vi.waitFor(() => expect(order).toHaveLength(3), { timeout: WAIT_MS });
    expect(order).toEqual(["work one", "work two", "fix one"]);
    await rig.settle();
  });

  it("is free only when the reviewer's session has closed", async () => {
    const stillOpen: string[][] = [];
    const open = new Set<string>();
    const rig = await startPanelRun({
      tasks: ["one"],
      options: { maxParallel: 1 },
      prepare: ({ threads }) => {
        const close = threads.closeThreadSession.bind(threads);
        threads.closeThreadSession = async (threadId) => {
          if (open.has(threadId)) await pause(3_000);
          open.delete(threadId);
          await close(threadId);
        };
      },
      onReviewer: ({ thread }) => {
        stillOpen.push([...open]);
        open.add(thread.id);
      },
    });
    await rig.settle();
    expect(stillOpen).toEqual([[], []]);
  });
});
