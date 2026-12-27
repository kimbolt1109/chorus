import { existsSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun } from "./quotaRig.js";
import { ALPHA, failed, folderOf, readIfThere, result, startRun, write } from "./retryRig.js";
import { cleanupTeamHarnesses, type RecordedTurn } from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const stage = { brief: "Do it", kind: "implement", difficulty: "easy" } as const;
const stages = [
  { ...stage, id: "one", title: "One" },
  { ...stage, id: "two", title: "Two" },
];
const plan = { ...ALPHA, topology: "pipeline", stages };
const isFirst = (turn: RecordedTurn) => turn.thread.title.includes("(One)");

describe("a pipeline stage that leaves the task's branch", () => {
  it.each([
    ["for one of its own", ["switch", "-c", "feat/alpha"]],
    ["for no branch at all", ["checkout", "--detach"]],
    ["by giving it another name", ["branch", "-m", "feat/alpha"]],
  ])("%s hands its work on all the same", async (_, command) => {
    let found: string | null = null;
    const run = await startRun({
      plan,
      options: { reviewersPerTask: 1 },
      worker: (turn) => {
        if (isFirst(turn)) {
          repoAt(folderOf(turn)).git(...command);
          write(turn, "alpha.txt", "the work\n");
        } else {
          found = readIfThere(folderOf(turn), "alpha.txt");
          write(turn, "two.txt", "two\n");
        }
        return result();
      },
    });

    await run.settle();

    expect(found).toBe("the work\n");
    expect(run.merged("alpha.txt")).toBe("the work");
    expect(run.merged("two.txt")).toBe("two");
    expect(run.task().branch).toMatch(/^chorus\/task\/alpha/);
  });

  it("stops the task when its work does not go on from where the stage began", async () => {
    let isAgain = false;
    let found: string | null = null;
    const run = await startRun({
      plan,
      options: { reviewersPerTask: 1 },
      worker: (turn) => {
        if (isFirst(turn)) {
          write(turn, "alpha.txt");
        } else if (isAgain) {
          found = readIfThere(folderOf(turn), "alpha.txt");
          write(turn, "again.txt", "more\n");
        } else {
          const folder = repoAt(folderOf(turn));
          folder.git("checkout", "--orphan", "feat/two");
          write(turn, "two.txt", "the work\n");
          folder.commit("a history of its own");
        }
        return result();
      },
    });

    const stopped = await run.escalate();
    const folder = stopped.pipeline!.worktreePath!;
    expect(stopped.escalation).toContain("feat/two");
    expect(stopped.escalation).toContain(folder);
    expect(existsSync(folder)).toBe(true);

    isAgain = true;
    await run.retry();
    await run.settle();

    expect(run.messages()).toMatch(/new folder.*stays on feat\/two/);
    expect(run.harness.repo.git("show", "feat/two:two.txt")).toBe("the work");
    expect(found).toBe("alpha\n");
    expect(run.merged("again.txt")).toBe("more");
  });

  it("does not let a later stage go on without the work of the stages before", async () => {
    const stagesRun: string[] = [];
    const run = await startRun({
      plan,
      options: { reviewersPerTask: 1 },
      worker: (turn, call) => {
        stagesRun.push(turn.thread.title);
        write(turn, isFirst(turn) ? "alpha.txt" : "two.txt");
        if (call > 2) return result();
        if (isFirst(turn)) return result();
        const folder = repoAt(folderOf(turn));
        const branch = folder.git("branch", "--show-current");
        folder.git("checkout", "--orphan", "feat/two");
        folder.commit("a history of its own");
        folder.git("branch", "-D", branch);
        return failed("the agent crashed");
      },
    });

    await run.escalate("the agent crashed");
    await run.retry();
    await run.escalate("is gone, and with it the work of the stages before");
    await run.retry();
    await run.settle();

    expect(stagesRun.filter((title) => title.includes("(One)"))).toHaveLength(2);
    expect(run.merged("alpha.txt")).toBe("alpha");
  });

  it("hands on what it had done when its account ran out of quota", async () => {
    let found: string | null = null;
    const run = await startQuotaRun({
      plan: { topology: "pipeline", stages },
      options: { routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
      worker: (turn, limit) => {
        if (isFirst(turn)) {
          write(turn, "alpha.txt");
          return result();
        }
        if (turn.thread.profileId === "codex-main") {
          repoAt(folderOf(turn)).git("switch", "-c", "feat/half");
          write(turn, "half.txt", "half\n");
          return limit(2);
        }
        found = readIfThere(folderOf(turn), "half.txt");
        return result();
      },
    });

    await run.settle();

    expect(run.turnsOf("worker")).toHaveLength(3);
    expect(found).toBe("half\n");
    expect(run.file("half.txt")).toBe("half");
  });
});
