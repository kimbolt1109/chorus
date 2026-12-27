import { afterEach, describe, expect, it } from "vitest";

import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun, type QuotaRun } from "./quotaRig.js";
import { folderOf, readIfThere, result, WAIT_MS, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

afterEach(cleanupTeamHarnesses);

const DECISION = "Use a map";
const decided = () =>
  fencedBlock("chorus-judge", { winner: "A", reasons: "fine", synthesis: DECISION, scores: [] });
const isImplementer = ({ thread }: RecordedTurn) => thread.title.startsWith("Implementer");

/** A debate on claude-main, whose implementer runs into a limit after half of the work. */
async function startDebate(hoursToReset: number | null, over: Partial<QuotaRun> = {}) {
  const found: Array<string | null> = [];
  const run = await startQuotaRun({
    plan: { topology: "debate" },
    options: { routing: routedTo([CLAUDE], { reviewers: [AGY], judges: [AGY] }) },
    judge: decided,
    worker: (turn, limit) => {
      if (!isImplementer(turn)) return result();
      found.push(readIfThere(folderOf(turn), "half.txt"));
      if (found.length > 1) {
        write(turn, "alpha.txt");
        return result();
      }
      write(turn, "half.txt", "half\n");
      return limit(hoursToReset);
    },
    ...over,
  });
  return { ...run, found, implementers: () => run.turnsOf("worker").filter(isImplementer) };
}

/** The work went on from what was there, and nobody debated or judged a second time. */
function expectNoSecondDebate(run: Awaited<ReturnType<typeof startDebate>>): void {
  expect(run.turnsOf("worker").filter((turn) => !isImplementer(turn))).toHaveLength(2);
  expect(run.turnsOf("judge")).toHaveLength(1);
  expect(run.implementers().at(-1)!.prompt).toContain(DECISION);
}

describe("the work of a debate's implementer that ran out of quota", { timeout: WAIT_MS }, () => {
  it("goes on with the account that the owner gives the waiting task to", async () => {
    const run = await startDebate(5);
    const { id } = await run.waits();

    await run.service().assign({ runId: run.run.id, taskId: id, assignee: CODEX });
    await run.settle();

    expect(run.implementers().map(({ thread }) => thread.profileId)).toEqual([
      CLAUDE.profileId,
      CODEX.profileId,
    ]);
    expect(run.found).toEqual([null, "half\n"]);
    expect(run.implementers()[1]!.prompt).toContain("Its work is already in this folder");
    expect(run.file("half.txt")).toBe("half");
    expectNoSecondDebate(run);
  });

  it.each([null, CODEX])("goes on when the owner retries the task (on %o)", async (assignee) => {
    const run = await startDebate(null);
    const { id } = await run.until(({ status }) => status === "escalated");
    expect(run.task().escalationCode).toBe("no_quota");

    const at = { runId: run.run.id, taskId: id };
    if (assignee !== null) await run.service().assign({ ...at, assignee });
    await run.service().retryTask(at);
    await run.settle();

    expect(run.found).toEqual([null, "half\n"]);
    expect(run.file("half.txt")).toBe("half");
    expect(run.task().assignee?.profileId).toBe((assignee ?? CLAUDE).profileId);
    expectNoSecondDebate(run);
  });

  it("is not debated again when nobody had quota to begin it", async () => {
    const run = await startDebate(null, {
      judge: () => {
        run.setUsed("claude-main", 100, null);
        return decided();
      },
      worker: (turn) => {
        if (isImplementer(turn)) write(turn, "alpha.txt");
        return result();
      },
    });
    const { id } = await run.until(({ status }) => status === "escalated");
    expect(run.task()).toMatchObject({ escalationCode: "no_quota", approach: DECISION });

    run.setUsed("claude-main", 1, 5);
    await run.service().retryTask({ runId: run.run.id, taskId: id });
    await run.settle();

    expect(run.implementers()).toHaveLength(1);
    expectNoSecondDebate(run);
  });
});
