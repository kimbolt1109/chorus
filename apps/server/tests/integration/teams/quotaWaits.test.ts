import { NEW_USAGE_LIMIT, type TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { REJECT } from "./panelRig.js";
import { AGY, CLAUDE, CODEX, routedTo, startQuotaRun, type QuotaRun } from "./quotaRig.js";
import { PASS, readIfThere, folderOf, result, WAIT_MS, write } from "./retryRig.js";
import { cleanupTeamHarnesses, fencedBlock, type RecordedTurn } from "./teamHarness.js";

afterEach(cleanupTeamHarnesses);

const passed = fencedBlock("chorus-verdict", PASS);
const rejected = fencedBlock("chorus-verdict", REJECT);
const accountsOf = (turns: RecordedTurn[]) => turns.map((turn) => turn.thread.profileId);
/** The task once it is merged, or once it stops for something else. */
const mergedOrStopped = (run: Awaited<ReturnType<typeof startQuotaRun>>) =>
  run.until(({ status, parked }) => parked !== undefined || /^(merged|escalated)$/.test(status));

describe("a task whose accounts have no quota", { timeout: WAIT_MS }, () => {
  it("tells the owner once, waits for the reset, and goes on by itself", async () => {
    const run = await startQuotaRun({ used: { "claude-main": [100, 2] } });
    const waiting = await run.waits();
    expect(waiting).toMatchObject({
      status: "ready",
      parked: { profileId: "claude-main", canStartAnyway: false },
      parkCount: 1,
    });
    run.readQuotas();
    run.pass(1.9);
    expect(run.turnsOf("worker")).toEqual([]);
    const notes = run.messages().filter(({ text }) => text.includes("waits for claude-main"));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.to).toBe("all");
    expect(notes[0]!.text).toMatch(/opens at .*\d\d:\d\d/);

    run.pass(0.2);
    await run.settle();
    expect(run.task().status).toBe("merged");
    expect(run.task().parked).toBeUndefined();
  });

  it("hears of a wait of more than six hours as of a task that needs them", async () => {
    const run = await startQuotaRun({ used: { "claude-main": [100, 30] } });
    await run.waits();
    const [note] = run.messages().filter(({ text }) => text.includes("waits for claude-main"));
    expect(note!.to).toBe("user");
  });

  it("goes to the owner after three waits in a row that led to nothing", async () => {
    const run = await startQuotaRun({ used: { "claude-main": [100, 2] } });
    for (let waits = 1; waits <= 3; waits += 1) {
      await run.until((task) => task.parkCount === waits);
      run.setUsed("claude-main", 100, 4);
      run.pass(3);
    }
    const task = await run.until(({ status }) => status === "escalated");
    expect(task.escalationCode).toBe("no_quota");
    expect(run.turnsOf("worker")).toEqual([]);
  });

  it("still waits after a restart, before any quota has been read", async () => {
    const run = await startQuotaRun({ used: { "claude-main": [100, 2] } });
    await run.waits();
    await run.restart();
    await run.harness.waitForRun(run.run.id, ({ status }) => status === "running");
    run.pass(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(run.turnsOf("worker")).toEqual([]);
    run.pass(1.1);
    await run.settle();
    expect(run.task().status).toBe("merged");
  });
});

describe("a run that leaves some of each account to its owner", { timeout: WAIT_MS }, () => {
  const used: QuotaRun["used"] = { "claude-main": [80, 4] };

  it("starts a new task once enough is left for the time to the reset", async () => {
    const run = await startQuotaRun({ options: { ...NEW_USAGE_LIMIT }, used });
    const { parked } = await run.waits();
    expect(parked).toMatchObject({ profileId: "claude-main", canStartAnyway: true });
    // 95 - 20 * share is 80 when three quarters of the five hours are left.
    const minutes = (Date.parse(parked!.opensAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(13);
    expect(minutes).toBeLessThanOrEqual(15);
    expect(run.turnsOf("worker")).toHaveLength(0);
    run.pass(0.3);
    await run.settle();
    expect(run.task().status).toBe("merged");
  });

  it("starts it at once with a number of the owner's own", async () => {
    const run = await startQuotaRun({ options: { usageCutoffPercent: 85 }, used });
    await run.settle();
    expect(run.messages().some(({ text }) => text.includes("waits for"))).toBe(false);
  });

  it("goes on with the next stage of a pipeline past the line for new tasks", async () => {
    const stage = { brief: "b", kind: "implement", difficulty: "easy" } as const;
    const stages = ["one", "two"].map((id) => ({ ...stage, id, title: id }));
    const run = await startQuotaRun({
      plan: { topology: "pipeline", stages },
      options: { ...NEW_USAGE_LIMIT },
      worker: (turn) => {
        write(turn, "alpha.txt", turn.thread.title);
        run.setUsed("claude-main", 82, 4);
        return result();
      },
    });
    expect((await mergedOrStopped(run)).status).toBe("merged");
    expect(run.turnsOf("worker")).toHaveLength(2);
  });

  it("has another account finish what a limit cut off, past the line for new tasks", async () => {
    for (const cutOffTurn of [1, 2]) {
      let calls = 0;
      const run = await startQuotaRun({
        options: { ...NEW_USAGE_LIMIT, routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
        used: { "codex-main": [85, 4] },
        reviewer: () => (calls === 1 ? rejected : passed),
        worker: (turn, limit) => {
          calls += 1;
          write(turn, "alpha.txt", `${calls}\n`);
          return calls === cutOffTurn ? limit(2) : result();
        },
      });
      expect((await mergedOrStopped(run)).status).toBe("merged");
      expect(accountsOf(run.turnsOf("worker")).slice(0, cutOffTurn + 1)).toEqual([
        ...Array.from({ length: cutOffTurn }, () => "claude-main"),
        "codex-main",
      ]);
    }
  });
});

describe("a worker that runs into its limit", { timeout: WAIT_MS }, () => {
  const half = (turn: RecordedTurn) => write(turn, "half.txt", "half\n");

  it("goes on in its session after the reset when nobody else can, also after a restart", async () => {
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        if (turn.turnIndex === 1) {
          half(turn);
          return limit(2);
        }
        write(turn, "alpha.txt");
        return result();
      },
    });
    const waiting = await run.waits();
    const [first] = run.turnsOf("worker");
    expect(waiting.cutOffThreadId).toBe(first!.thread.id);
    expect(run.harness.repo.git("show", `${waiting.branch}:half.txt`)).toBe("half");

    await run.restart();
    run.pass(2.1);
    await run.settle();
    const [, second] = run.turnsOf("worker");
    expect(second!.thread.id).toBe(first!.thread.id);
    expect(second!.prompt).toContain("Go on from where you stopped");
    expect(second!.prompt).toContain("Write alpha.txt");
    expect(run.file("half.txt")).toBe("half");
    expect(run.task().status).toBe("merged");
    expect(run.task().cutOffThreadId).toBeUndefined();
  });

  it("leaves its branch to another account that is open", async () => {
    let found: string | null = null;
    const run = await startQuotaRun({
      options: { routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
      worker: (turn, limit) => {
        if (turn.thread.profileId === "claude-main") {
          half(turn);
          return limit(2);
        }
        found = readIfThere(folderOf(turn), "half.txt");
        write(turn, "alpha.txt");
        return result();
      },
    });
    await run.settle();
    const workers = run.turnsOf("worker");
    expect(accountsOf(workers)).toEqual(["claude-main", "codex-main"]);
    expect(found).toBe("half\n");
    expect(workers[1]!.prompt).toContain("Its work is already in this folder");
    expect(run.file("half.txt")).toBe("half");
    expect(run.messages().map(({ text }) => text)).toContainEqual(
      expect.stringContaining("ran out of quota (You have reached your limit)"),
    );
  });

  it("is with the owner when nobody can say when the limit ends", async () => {
    const run = await startQuotaRun({ worker: (_, limit) => limit(null) });
    const task = await run.until(({ status }) => status === "escalated");
    expect(task.escalationCode).toBe("no_quota");
    // The provider's word is tried once more, as any failure that may pass.
    expect(run.turnsOf("worker").length).toBeLessThanOrEqual(2);
  });

  it("waits for the reset that its account reports when the failure names none", async () => {
    const run = await startQuotaRun({
      used: { "claude-main": [96, 3] },
      options: { usageCutoffPercent: 100 },
      worker: (turn, limit) => {
        write(turn, "alpha.txt");
        return turn.turnIndex === 1 ? limit(null) : result();
      },
    });
    expect((await run.waits()).parked).toMatchObject({ profileId: "claude-main" });
    run.pass(3.1);
    await run.settle();
  });
});

describe("the fix of a review that runs into a limit", { timeout: WAIT_MS }, () => {
  it("goes to another account and keeps the round and its verdicts", async () => {
    let calls = 0;
    const run = await startQuotaRun({
      options: { routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }), maxReviewRounds: 2 },
      reviewer: () => (calls === 1 ? rejected : passed),
      worker: (turn, limit) => {
        calls += 1;
        write(turn, "alpha.txt", `${calls}\n`);
        return calls === 2 ? limit(2) : result();
      },
    });
    await run.settle();
    expect(accountsOf(run.turnsOf("worker"))).toEqual(["claude-main", "claude-main", "codex-main"]);
    expect(run.turnsOf("worker")[2]!.prompt).toContain("Wrong text");
    expect(run.task().verdicts.map(({ round, decision }) => [round, decision])).toEqual([
      [1, "fail"],
      [2, "pass"],
    ]);
    expect(run.file("alpha.txt")).toBe("3");
  });

  it("waits and is asked for again in the same session when nobody else can", async () => {
    let calls = 0;
    const run = await startQuotaRun({
      reviewer: () => (calls === 1 ? rejected : passed),
      worker: (turn, limit) => {
        calls += 1;
        write(turn, "alpha.txt", `${calls}\n`);
        return calls === 2 ? limit(2) : result();
      },
    });
    const waiting = await run.waits();
    expect(waiting).toMatchObject({ status: "reviewed", reviewRound: 1 });
    expect(waiting.verdicts).toHaveLength(1);
    run.pass(2.1);
    await run.settle();
    const ids = run.turnsOf("worker").map(({ thread }) => thread.id);
    expect(new Set(ids).size).toBe(1);
    expect(run.task().verdicts.map(({ round }) => round)).toEqual([1, 2]);
  });
});

describe("such a fix in a run with a number of its owner's own", { timeout: WAIT_MS }, () => {
  it("waits for its own session when the number keeps the other account from it", async () => {
    let calls = 0;
    const run = await startQuotaRun({
      options: { usageCutoffPercent: 85, routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
      used: { "codex-main": [92, 4] },
      reviewer: () => (calls === 1 ? rejected : passed),
      worker: (turn, limit) => {
        calls += 1;
        write(turn, "alpha.txt", `${calls}\n`);
        return calls === 2 ? limit(2) : result();
      },
    });
    expect(await run.waits()).toMatchObject({
      status: "reviewed",
      parked: { profileId: "claude-main" },
    });
    run.pass(2.1);
    await run.settle();
    expect(new Set(run.turnsOf("worker").map(({ thread }) => thread.id)).size).toBe(1);
  });
});

describe("a reviewer that runs into its limit", { timeout: WAIT_MS }, () => {
  it("is replaced by another one", async () => {
    const run = await startQuotaRun({
      reviewer: (turn, limit) => (turn.thread.profileId === "codex-main" ? limit(2) : undefined),
    });
    await run.settle();
    expect(accountsOf(run.turnsOf("reviewer"))).toEqual(["codex-main", "agy-main"]);
    expect(run.task().verdicts).toHaveLength(1);
  });

  it("is waited for when nobody can replace it, and the other verdict stands", async () => {
    let isOut = true;
    const run = await startQuotaRun({
      options: { reviewersPerTask: 2 },
      reviewer: (turn, limit) =>
        turn.thread.profileId === "agy-main" && isOut ? limit(2) : undefined,
    });
    const waiting = await run.until(
      (task) => task.parked !== undefined && task.verdicts.length === 1,
    );
    expect(waiting.status).toBe("in_review");
    isOut = false;
    run.pass(2.1);
    await run.settle();
    expect(accountsOf(run.turnsOf("reviewer")).sort()).toEqual([
      "agy-main",
      "agy-main",
      "codex-main",
    ]);
    expect(run.task()).toMatchObject({ status: "merged", reviewRound: 1 });
    expect(run.task().verdicts).toHaveLength(2);
  });

  it("is still waited for after a restart", async () => {
    let isOut = true;
    const run = await startQuotaRun({
      options: { reviewersPerTask: 2 },
      reviewer: (turn, limit) =>
        turn.thread.profileId === "agy-main" && isOut ? limit(2) : undefined,
    });
    await run.until((task) => task.parked !== undefined && task.verdicts.length === 1);
    await run.restart();
    await run.until(({ status }) => status === "awaiting_review");
    expect(run.task().parked).toMatchObject({ profileId: "agy-main" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(run.turnsOf("reviewer")).toHaveLength(2);
    isOut = false;
    run.setUsed("agy-main", 0, 5);
    run.setUsed("codex-main", 0, 5);
    run.setUsed("claude-main", 0, 5);
    run.pass(2.1);
    await run.settle();
    expect(run.task().verdicts).toHaveLength(2);
  });

  it("is waited for again when a wait that a restart interrupted changed nothing", async () => {
    let isOut = true;
    const run = await startQuotaRun({
      options: { reviewersPerTask: 2 },
      reviewer: (turn, limit) =>
        turn.thread.profileId === "agy-main" && isOut ? limit(2) : undefined,
    });
    await run.until((task) => task.parked !== undefined && task.verdicts.length === 1);
    await run.restart();
    const isBack = ({ status, parked }: TeamTask) => status === "awaiting_review" && !!parked;
    const { parked } = await run.until(isBack);
    for (const id of ["claude-main", "codex-main"]) run.setUsed(id, 10, 5);
    run.setUsed("agy-main", 100, 5);
    run.pass(2.1);
    const again = await run.until((task) => task.parked?.until !== parked!.until);
    expect(again).toMatchObject({
      status: "awaiting_review",
      parked: { profileId: "agy-main" },
    });

    // Now nobody can say when, so the owner decides; the verdict that is in stays.
    run.setUsed("agy-main", 100, null);
    run.pass(5.1);
    const { escalationCode } = await run.until(({ status }) => status === "escalated");
    expect(escalationCode).toBe("no_quota");
    isOut = false;
    run.setUsed("agy-main", 0, 5);
    await run.service().retryTask({ runId: run.run.id, taskId: again.id });
    await run.settle();
    expect(run.turnsOf("worker")).toHaveLength(1);
    expect(accountsOf(run.turnsOf("reviewer")).sort()).toEqual([
      "agy-main",
      "agy-main",
      "codex-main",
    ]);
    expect(run.task()).toMatchObject({ status: "merged", reviewRound: 1 });
  });

  it("leaves the review to the owner when nobody can say when the limit ends", async () => {
    const run = await startQuotaRun({
      options: { reviewersPerTask: 2 },
      reviewer: (turn, limit) => (turn.thread.profileId === "agy-main" ? limit(null) : undefined),
    });
    const task = await run.until(({ status }) => status === "escalated");
    expect(task).toMatchObject({ escalationCode: "no_quota", reviewGap: true });
    expect(task.verdicts).toHaveLength(1);
    expect(task.escalation).toContain("You have reached your limit");
  });
});

describe("attempts, judges and debates that run into a limit", { timeout: WAIT_MS }, () => {
  const workers = routedTo([CLAUDE, CODEX], { reviewers: [AGY], judges: [AGY, CLAUDE] });
  const verdictOf = (synthesis = "") =>
    fencedBlock("chorus-judge", { winner: "A", reasons: "It is good", synthesis });
  const attempt = (turn: RecordedTurn) => {
    write(turn, "alpha.txt", `${turn.thread.title}\n`);
    return result();
  };

  it("has another judge read the same attempts", async () => {
    const run = await startQuotaRun({
      plan: { topology: "best_of_n", n: 2 },
      options: { routing: workers },
      worker: attempt,
      judge: (turn, limit) => (turn.thread.profileId === "agy-main" ? limit(2) : verdictOf()),
      reviewer: () => undefined,
    });
    await run.waits().then((task) => expect(task.status).toBe("awaiting_review"));
    expect(accountsOf(run.turnsOf("judge"))).toEqual(["agy-main", "claude-main"]);
    expect(run.turnsOf("worker")).toHaveLength(2);
  });

  it("starts the attempts again after the reset when all of them were cut off", async () => {
    let isOut = true;
    const run = await startQuotaRun({
      plan: { topology: "best_of_n", n: 2 },
      options: { routing: workers },
      worker: (turn, limit) => (isOut ? limit(2) : attempt(turn)),
      judge: () => verdictOf(),
    });
    expect(await run.waits()).toMatchObject({ status: "ready", escalation: null });
    isOut = false;
    run.pass(2.1);
    await run.settle();
    expect(run.turnsOf("worker")).toHaveLength(4);
  });

  it("carries out what a debate decided once an account opens, without a second debate", async () => {
    const run = await startQuotaRun({
      plan: { topology: "debate" },
      options: { routing: workers },
      worker: (turn, limit) => {
        if (turn.thread.title.startsWith("Proposal")) return result();
        return turn.turnIndex === 1 ? limit(2) : attempt(turn);
      },
      judge: () => {
        run.setUsed("codex-main", 100, 4);
        return verdictOf("Use a map");
      },
    });
    const waiting = await run.waits();
    expect(waiting).toMatchObject({ status: "ready", approach: "Use a map" });
    run.pass(2.1);
    await run.settle();
    const titles = run.turnsOf("worker").map(({ thread }) => thread.title);
    expect(titles.filter((title) => title.startsWith("Proposal"))).toHaveLength(2);
    expect(run.turnsOf("worker").at(-1)!.prompt).toContain("Use a map");
    expect(run.turnsOf("judge")).toHaveLength(1);
  });
});

describe("a pipeline stage that runs into its limit", { timeout: WAIT_MS }, () => {
  const stage = { brief: "b", kind: "implement", difficulty: "easy" } as const;
  const stages = [
    { ...stage, id: "one", title: "One" },
    { ...stage, id: "two", title: "Two" },
  ];
  const plan = { topology: "pipeline" as const, stages };

  it("is finished by another account in the same folder", async () => {
    let found: string | null = null;
    const run = await startQuotaRun({
      plan,
      options: { routing: routedTo([CLAUDE, CODEX], { reviewers: [AGY] }) },
      worker: (turn, limit) => {
        if (turn.thread.title.includes("(One)")) {
          write(turn, "alpha.txt");
          return result();
        }
        if (turn.thread.profileId === "codex-main") {
          write(turn, "half.txt", "half\n");
          return limit(2);
        }
        found = readIfThere(folderOf(turn), "half.txt");
        return result();
      },
    });
    await run.settle();
    expect(accountsOf(run.turnsOf("worker"))).toEqual(["claude-main", "codex-main", "claude-main"]);
    expect(found).toBe("half\n");
    expect(run.turnsOf("worker")[2]!.prompt).toContain("Its work is already in this folder");
    expect(run.file("half.txt")).toBe("half");
  });

  it("goes on in its session after the reset when nobody else can", async () => {
    const run = await startQuotaRun({
      plan,
      worker: (turn, limit) => {
        write(turn, "alpha.txt", `${turn.thread.title} ${turn.turnIndex}\n`);
        return turn.thread.title.includes("(Two)") && turn.turnIndex === 1 ? limit(2) : result();
      },
    });
    expect(await run.waits()).toMatchObject({ status: "ready" });
    run.pass(2.1);
    await run.settle();
    const ids = run.turnsOf("worker").map(({ thread }) => thread.id);
    expect(ids[1]).toBe(ids[2]);
    expect(run.task().pipeline?.completedStages).toHaveLength(2);
  });
});

describe("a long task that runs into its limit again and again", { timeout: WAIT_MS }, () => {
  it("waits each time as long as it works in between", async () => {
    let turns = 0;
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        turns += 1;
        write(turn, "alpha.txt", `${turns}\n`);
        if (turns <= 5) run.workFor(1);
        return turns <= 5 ? limit(2) : result();
      },
    });
    for (let waits = 1; waits <= 5; waits += 1) {
      const isWaiting = (task: TeamTask) =>
        task.parked !== undefined || task.status === "escalated";
      expect(await run.until((task) => turns === waits && isWaiting(task))).toMatchObject({
        status: "ready",
        parkCount: 1,
      });
      run.pass(2.1);
    }
    await run.settle();
    expect(turns).toBe(6);
  });
});

describe("what the owner can do with a task that waits", { timeout: WAIT_MS }, () => {
  it("has the account used although the run's own cutoff is reached", async () => {
    const run = await startQuotaRun({ used: { "claude-main": [92, 30] } });
    const { id, parked } = await run.waits();
    expect(parked).toMatchObject({ canStartAnyway: true });
    const [note] = run.messages().filter(({ text }) => text.includes("waits for claude-main"));
    expect(note!.text).toContain("use the account anyway");
    await run.service().retryTask({ runId: run.run.id, taskId: id });
    await run.settle();
    expect(run.task().isPastCutoff).toBe(true);
  });

  it("has the account tried again before the time its provider named", async () => {
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        write(turn, "alpha.txt", `${turn.turnIndex}\n`);
        return turn.turnIndex === 1 ? limit(4) : result();
      },
    });
    const { id } = await run.waits();
    // The owner has bought more, which no reading shows of a limit that none has shown.
    run.readQuotas();
    expect(run.task().parked).toMatchObject({ profileId: "claude-main" });
    await run.service().retryTask({ runId: run.run.id, taskId: id });
    await run.settle();
    expect(run.turnsOf("worker")).toHaveLength(2);
  });

  it("goes on by itself when the provider gives quota back early", async () => {
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        write(turn, "alpha.txt", `${turn.turnIndex}\n`);
        return turn.turnIndex === 1 ? limit(4) : result();
      },
    });
    await run.waits();
    run.setUsed("claude-main", 100, 4);
    run.readQuotas();
    expect(run.task().parked).toBeDefined();
    run.setUsed("claude-main", 3, 5);
    run.readQuotas();
    await run.settle();
    expect(run.turnsOf("worker")).toHaveLength(2);
  });

  it("gives it to another account, which goes on from its branch", async () => {
    const run = await startQuotaRun({
      worker: (turn, limit) => {
        write(turn, "half.txt", "half\n");
        write(turn, "alpha.txt");
        return turn.thread.profileId === "claude-main" ? limit(2) : result();
      },
      options: { routing: routedTo([CLAUDE], { reviewers: [AGY] }) },
    });
    const { id } = await run.waits();
    await run.service().assign({ runId: run.run.id, taskId: id, assignee: CODEX });
    await run.settle();
    expect(accountsOf(run.turnsOf("worker"))).toEqual(["claude-main", "codex-main"]);
    expect(run.turnsOf("worker")[1]!.prompt).toContain("Its work is already in this folder");
  });

  it("skips it, also when it waits for a reviewer", async () => {
    const run = await startQuotaRun({
      used: { "agy-main": [100, 3] },
      reviewer: (_, limit) => limit(2),
    });
    const { id, status } = await run.waits();
    expect(status).toBe("in_review");
    await run.service().skipTask({ runId: run.run.id, taskId: id });
    expect(run.task().status).toBe("skipped");
    expect(run.task().parked).toBeUndefined();
  });
});
