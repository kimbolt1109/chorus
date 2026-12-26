import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlannedTask, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { hermeticEnv, removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
  type TurnScript,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const WAIT_MS = 150_000;
const TEST_FILE = "tests/alpha.test.ts";

function planned(id: string): PlannedTask {
  return {
    id,
    title: id,
    brief: `Write ${id}.txt`,
    dependsOn: [],
    area: [`${id}.txt`],
    kind: "implement",
    difficulty: "easy",
    topology: "solo",
    acceptance: [`${id}.txt exists`],
  };
}

type Helper = (turn: RecordedTurn) => Promise<void> | void;

interface Roles {
  worker?: (turn: RecordedTurn, taskId: string) => Promise<void> | void;
  fixer?: Helper;
  resolver?: Helper;
}

const folderOf = (turn: RecordedTurn): string => turn.thread.worktree!.path;

function writeOwnFile(turn: RecordedTurn, taskId: string): void {
  writeFileSync(join(folderOf(turn), `${taskId}.txt`), "done\n");
}

function script(tasks: PlannedTask[], roles: Roles): TurnScript {
  return async (turn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
    }
    if (role === "reviewer") {
      return fencedBlock("chorus-verdict", {
        decision: "pass",
        score: 95,
        summary: "Fine",
        issues: [],
      });
    }
    if (role === "fixer" || role === "resolver") {
      await roles[role]?.(turn);
      return "Looked.";
    }
    const taskId = turn.thread.team?.taskId ?? "";
    await (roles.worker ?? writeOwnFile)(turn, taskId);
    return fencedBlock("chorus-result", {
      summary: `Wrote ${taskId}`,
      filesChanged: [`${taskId}.txt`],
      checks: [],
      openQuestions: [],
    });
  };
}

/** The check of the integration folder fails while `broken` says so; task folders always pass. */
function checkOf(broken: (cwd: string, run: number) => boolean): CheckCommandRunner {
  let runs = 0;
  return {
    run: async (cwd, command) => {
      const integration = cwd.endsWith("integration");
      if (integration) runs += 1;
      const failed = integration && broken(cwd, runs);
      return { command, passed: !failed, exitCode: failed ? 1 : 0, tail: failed ? "FAIL" : "ok" };
    },
  };
}

/** Fails once `alpha` is merged, until the committed test is gone or `fixed.ok` is there. */
const clash = checkOf(
  (cwd) =>
    existsSync(join(cwd, TEST_FILE)) &&
    existsSync(join(cwd, "alpha.txt")) &&
    !existsSync(join(cwd, "fixed.ok")),
);

function withTest(harness: TeamTestHarness): TeamTestHarness {
  harness.repo.write(TEST_FILE, 'it("works", () => {});\n');
  harness.repo.commit("add a test");
  return harness;
}

async function create(harness: TeamTestHarness, options: Partial<TeamOptions> = {}) {
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({
      reviewersPerTask: 0,
      requirePlanApproval: false,
      requireFinalApproval: false,
      ...options,
    }),
  });
  return run.id;
}

const settled = (harness: TeamTestHarness, runId: string) =>
  harness.waitForRun(
    runId,
    ({ status }) => ["completed", "failed", "awaiting_final_approval"].includes(status),
    WAIT_MS,
  );

function onBranch(harness: TeamTestHarness, runId: string): string[] {
  const branch = harness.rig.store.getTeamRun(runId)!.integrationBranch!;
  return harness.repo.git("ls-tree", "-r", "--name-only", branch).split("\n");
}

function commit(cwd: string, message: string): void {
  const env = Object.fromEntries(
    Object.entries(hermeticEnv()).filter((entry): entry is [string, string] => !!entry[1]),
  );
  execFileSync("git", ["add", "-A"], { cwd, env });
  execFileSync("git", ["commit", "--quiet", "--message", message], { cwd, env });
}

/** A turn that stops half way, so that the server can go away while it runs. */
function stuck() {
  let release!: () => void;
  let reached!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const running = new Promise<void>((resolve) => (reached = resolve));
  return {
    running,
    release,
    wait: async () => {
      reached();
      await released;
    },
  };
}

describe("a resolver that does not finish", () => {
  const sharedBy = (turn: RecordedTurn, taskId: string) =>
    writeFileSync(join(folderOf(turn), "shared.txt"), `from ${taskId}\n`);

  it("leaves nothing for the next resolver to commit unseen", async () => {
    let resolvers = 0;
    const tasks = [planned("a"), planned("b"), planned("c")];
    const harness: TeamTestHarness = withTest(
      createTeamHarness({
        script: script(tasks, {
          // Each answers only once the one before it is settled, so the merge order is fixed.
          worker: async (turn, taskId) => {
            const runId = turn.thread.team!.runId;
            if (taskId === "b") {
              await harness.waitForTask(runId, "a", (t) => t.status === "merged", WAIT_MS);
            }
            if (taskId === "c") {
              await harness.waitForTask(runId, "b", (t) => t.status === "escalated", WAIT_MS);
            }
            sharedBy(turn, taskId);
          },
          resolver: (turn) => {
            resolvers += 1;
            // The first gives up with the markers in place, after removing a test.
            if (resolvers === 1) rmSync(join(folderOf(turn), TEST_FILE));
            else writeFileSync(join(folderOf(turn), "shared.txt"), "from both\n");
          },
        }),
      }),
    );

    const runId = await create(harness);
    await harness.waitForTask(runId, "c", (task) => task.status === "merged", WAIT_MS);
    const failed = harness.rig.store.listTeamTasks(runId).find((t) => t.status === "escalated")!;
    await harness.service.skipTask({ runId, taskId: failed.id });
    await settled(harness, runId);

    expect(resolvers).toBe(2);
    expect(onBranch(harness, runId)).toContain(TEST_FILE);
  });

  it("cannot turn the final check green with what it left behind", async () => {
    let fixers = 0;
    const tasks = [planned("alpha"), planned("beta")];
    const harness: TeamTestHarness = withTest(
      createTeamHarness({
        checkCommand: "pnpm test",
        checkRunner: clash,
        script: script(tasks, {
          worker: async (turn, taskId) => {
            const runId = turn.thread.team!.runId;
            if (taskId === "beta") {
              await harness.waitForTask(runId, "alpha", (t) => t.status === "merged", WAIT_MS);
            }
            writeOwnFile(turn, taskId);
            sharedBy(turn, taskId);
          },
          resolver: (turn) => rmSync(join(folderOf(turn), TEST_FILE)),
          fixer: () => void (fixers += 1),
        }),
      }),
    );

    const runId = await create(harness);
    const blocked = await harness.waitForTask(
      runId,
      "beta",
      (task) => task.status === "escalated",
      WAIT_MS,
    );
    await harness.service.skipTask({ runId, taskId: blocked.id });
    const run = await settled(harness, runId);

    expect(onBranch(harness, runId)).toEqual(expect.arrayContaining([TEST_FILE, "alpha.txt"]));
    expect(run.status).toBe("failed");
    expect(fixers).toBeGreaterThan(0);
  });
});

describe("a fixer turn the server did not see to its end", () => {
  async function interrupted(commitsItself: boolean, hard: boolean) {
    const turn = stuck();
    const harness = withTest(
      createTeamHarness({
        checkCommand: "pnpm test",
        checkRunner: clash,
        script: script([planned("alpha")], {
          fixer: async (current) => {
            rmSync(join(folderOf(current), TEST_FILE));
            if (commitsItself) commit(folderOf(current), "the fixer removes the test");
            await turn.wait();
          },
        }),
      }),
    );
    const runId = await create(harness);
    await turn.running;

    // A hard stop leaves the first server's turn hanging while the next one recovers.
    if (!hard) {
      const down = harness.service.shutdown();
      turn.release();
      await down;
    }
    const next = harness.rebuildService(
      script([planned("alpha")], {
        fixer: (current) => writeFileSync(join(folderOf(current), "fixed.ok"), "yes\n"),
      }),
    );
    next.recoverOnStartup();
    const run = await settled(harness, runId);
    if (hard) {
      const down = harness.service.shutdown();
      turn.release();
      await down;
    }
    return { harness, runId, run };
  }

  it.each([
    ["committed by the fixer, after a shutdown", true, false],
    ["left uncommitted, after a shutdown", false, false],
    ["committed by the fixer, after a crash", true, true],
    ["left uncommitted, after a crash", false, true],
  ])("is thrown away: %s", async (_name, commitsItself, hard) => {
    const { harness, runId, run } = await interrupted(commitsItself, hard);

    expect(onBranch(harness, runId)).toContain(TEST_FILE);
    expect(onBranch(harness, runId)).toContain("fixed.ok");
    expect(run.status).toBe("completed");
  });
});

describe("a resolver turn the server did not see to its end", () => {
  it("is thrown away, its own commit included", async () => {
    const turn = stuck();
    const tasks = [planned("one"), planned("two")];
    const worker = (current: RecordedTurn, taskId: string) =>
      writeFileSync(join(folderOf(current), "shared.txt"), `from ${taskId}\n`);
    const resolve = (current: RecordedTurn) =>
      writeFileSync(join(folderOf(current), "shared.txt"), "from both\n");
    const harness = withTest(
      createTeamHarness({
        script: script(tasks, {
          worker,
          resolver: async (current) => {
            resolve(current);
            rmSync(join(folderOf(current), TEST_FILE));
            commit(folderOf(current), "the resolver commits by itself");
            await turn.wait();
          },
        }),
      }),
    );
    const runId = await create(harness);
    await turn.running;

    const next = harness.rebuildService(script(tasks, { worker, resolver: resolve }));
    next.recoverOnStartup();
    const run = await settled(harness, runId);
    const down = harness.service.shutdown();
    turn.release();
    await down;

    expect(onBranch(harness, runId)).toContain(TEST_FILE);
    expect(run.status).toBe("completed");
    // The owner's own folder is never touched.
    expect(harness.repo.git("status", "--porcelain")).toBe("");
    expect(harness.repo.git("log", "--format=%s", "-1", "main")).toBe("add a test");
  });
});

describe("a final check that failed once", () => {
  it("is run again when the fixer does not finish", async () => {
    // The check after the second merge fails once, for a reason that does not come back.
    const flaky = checkOf((_cwd, run) => run === 2);
    const tasks = [planned("a"), planned("b")];
    const base = script(tasks, {});
    const harness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: flaky,
      script: (turn) =>
        turn.thread.team?.role === "fixer"
          ? {
              runId: "fix",
              status: "failed",
              finalText: "",
              failure: { class: "usage_limit", message: "out of quota", retryable: false },
              tokens: null,
            }
          : base(turn),
    });

    const runId = await create(harness);
    const run = await settled(harness, runId);

    expect(run.failure).toBeNull();
    expect(run.status).toBe("completed");
  });
});
