import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlannedTask, TeamOptions } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const WAIT_MS = 150_000;
const PASS = { decision: "pass", score: 95, summary: "The change is justified", issues: [] };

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

interface Roles {
  worker?: (turn: RecordedTurn, taskId: string) => void | Promise<void>;
  fixer?: (turn: RecordedTurn) => void;
  resolver?: (turn: RecordedTurn) => void;
}

function writeOwnFile(turn: RecordedTurn, taskId: string): void {
  writeFileSync(join(turn.thread.worktree!.path, `${taskId}.txt`), "done\n");
}

async function reply(turn: RecordedTurn, tasks: PlannedTask[], roles: Roles): Promise<string> {
  const role = turn.thread.team?.role;
  if (role === "conductor") {
    if (turn.prompt.includes("Write the summary")) return "Done.";
    return fencedBlock("chorus-plan", { summary: "Plan", risks: [], tasks });
  }
  if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
  if (role === "fixer") {
    roles.fixer?.(turn);
    return "Looked at the check.";
  }
  if (role === "resolver") {
    roles.resolver?.(turn);
    return "Resolved.";
  }
  const taskId = turn.thread.team?.taskId ?? "";
  await (roles.worker ?? writeOwnFile)(turn, taskId);
  return fencedBlock("chorus-result", {
    summary: `Wrote ${taskId}`,
    filesChanged: [`${taskId}.txt`],
    checks: [],
    openQuestions: [],
  });
}

/** A check that fails with `tail` in every folder `fails` says so, counting integration runs. */
function checkWhen(fails: (cwd: string) => boolean, tail = "FAIL: the suite is broken") {
  const integration: string[] = [];
  const runner: CheckCommandRunner = {
    run: async (cwd, command) => {
      if (cwd.endsWith("integration")) integration.push(cwd);
      const failed = fails(cwd);
      return { command, passed: !failed, exitCode: failed ? 1 : 0, tail: failed ? tail : "ok" };
    },
  };
  return { runner, integration };
}

async function runTeam(
  harness: TeamTestHarness,
  options: Partial<TeamOptions> = {},
): Promise<string> {
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship it",
    options: defaultTeamOptions({ reviewersPerTask: 0, requirePlanApproval: false, ...options }),
  });
  await harness.waitForRun(
    run.id,
    ({ status }) => status === "awaiting_final_approval" || status === "completed",
    WAIT_MS,
  );
  return run.id;
}

function notices(harness: TeamTestHarness, runId: string): string[] {
  return harness.rig.store.listTeamMessages(runId, { limit: 100 }).map((message) => message.text);
}

const bothExist = (cwd: string): boolean =>
  existsSync(join(cwd, "a.txt")) && existsSync(join(cwd, "b.txt"));

describe("the check after each merge", () => {
  it("names the merge that broke a check which both branches pass alone", async () => {
    const tasks = [planned("a"), planned("b")];
    const check = checkWhen(bothExist, "FAIL: a and b clash");
    const harness: TeamTestHarness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: check.runner,
      script: (turn) =>
        reply(turn, tasks, {
          worker: async (current, taskId) => {
            // `b` answers only once `a` is in, so the merge order is fixed.
            if (taskId === "b") {
              const runId = current.thread.team!.runId;
              await harness.waitForTask(runId, "a", (task) => task.status === "merged", WAIT_MS);
            }
            writeOwnFile(current, taskId);
          },
        }),
    });

    const runId = await runTeam(harness);

    const blamed = notices(harness, runId).filter((text) => text.includes("merging it"));
    expect(blamed).toHaveLength(1);
    expect(blamed[0]).toContain('Task "b"');
    expect(blamed[0]).toContain("passed before this merge");
    expect(blamed[0]).toContain("FAIL: a and b clash");
    // Nothing is reverted: both tasks stay merged.
    const branch = harness.rig.store.getTeamRun(runId)!.integrationBranch!;
    const files = harness.repo.git("ls-tree", "-r", "--name-only", branch).split("\n");
    expect(files).toEqual(expect.arrayContaining(["a.txt", "b.txt"]));
    // Kept with the run, so a restart before the fixer's turn does not lose it.
    expect(harness.rig.store.getTeamRun(runId)!.checkBrokenBy).toMatchObject([
      { taskId: "b", news: "it passed before this merge" },
    ]);
    // One run per merge and one after each of the two fixer turns; the final check reuses the last.
    expect(check.integration).toHaveLength(4);
  });

  it("does not check the same files twice", async () => {
    const tasks = [planned("a"), planned("b")];
    const check = checkWhen(() => false);
    const harness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: check.runner,
      script: (turn) => reply(turn, tasks, {}),
    });

    await runTeam(harness);

    expect(check.integration).toHaveLength(2);
  });

  it("says nothing about a failure that was there before the merges", async () => {
    const tasks = [planned("a"), planned("b")];
    const harness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: checkWhen(() => true).runner,
      script: (turn) => reply(turn, tasks, {}),
    });

    const runId = await runTeam(harness);

    expect(notices(harness, runId).filter((text) => text.includes("merging it"))).toEqual([]);
  });
});

describe("a helper that takes tests away", () => {
  const TEST_FILE = "tests/alpha.test.ts";

  /** The committed test fails once `alpha` is merged, until it or the clash is gone. */
  function clashing(fixer: (turn: RecordedTurn) => void) {
    const check = checkWhen(
      (cwd) =>
        existsSync(join(cwd, TEST_FILE)) &&
        existsSync(join(cwd, "alpha.txt")) &&
        !existsSync(join(cwd, "fixed.ok")) &&
        cwd.endsWith("integration"),
    );
    const harness = createTeamHarness({
      checkCommand: "pnpm test",
      checkRunner: check.runner,
      script: (turn) => reply(turn, [planned("alpha")], { fixer }),
    });
    harness.repo.write(TEST_FILE, 'it("works", () => {});\n');
    harness.repo.commit("add a test");
    return harness;
  }

  it("cannot complete a run without approval after a fixer deletes a test", async () => {
    const harness = clashing((turn) => rmSync(join(turn.thread.worktree!.path, TEST_FILE)));

    const runId = await runTeam(harness, { requireFinalApproval: false });

    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.status).toBe("awaiting_final_approval");
    expect(run.heldForOwner?.join(" ")).toContain(`deleted the test file ${TEST_FILE}`);
    expect(run.summary).toContain("## Needs your approval");
    expect(run.summary).toContain(`deleted the test file ${TEST_FILE}`);
    const second = harness.turns.filter((turn) => turn.thread.team?.role === "reviewer");
    expect(second).toHaveLength(1);
    expect(second[0]!.thread.profileId).toBe("codex-main");
    expect(second[0]!.thread.mode).toBe("plan");
    expect(second[0]!.prompt).toContain(TEST_FILE);
    expect(second[0]!.prompt).toContain('-it("works", () => {});');
    expect(notices(harness, runId).some((text) => text.includes("The change is justified"))).toBe(
      true,
    );

    await harness.service.finish({ runId, action: "merge" });
    expect(existsSync(join(harness.repo.dir, TEST_FILE))).toBe(false);
  });

  it("completes a run without approval when the fixer leaves the tests alone", async () => {
    const harness = clashing((turn) => {
      writeFileSync(join(turn.thread.worktree!.path, "fixed.ok"), "yes\n");
    });

    const runId = await runTeam(harness, { requireFinalApproval: false });

    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.status).toBe("completed");
    expect(run.heldForOwner).toBeUndefined();
    expect(harness.turns.filter((turn) => turn.thread.team?.role === "reviewer")).toEqual([]);
  });

  it("holds a fixer that removes one test from a file it keeps", async () => {
    const harness = clashing((turn) => {
      writeFileSync(join(turn.thread.worktree!.path, TEST_FILE), 'it("other", () => {});\n');
      writeFileSync(join(turn.thread.worktree!.path, "fixed.ok"), "yes\n");
    });
    harness.repo.write(TEST_FILE, 'it("works", () => {});\n\nit("other", () => {});\n');
    harness.repo.commit("add a second test");

    const runId = await runTeam(harness, { requireFinalApproval: false });

    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.status).toBe("awaiting_final_approval");
    expect(run.heldForOwner?.join(" ")).toContain(`removed 1 test from ${TEST_FILE}: works`);
  });

  it("holds a resolver that skips a test in place of the skip it dropped", async () => {
    const shared = "tests/shared.test.ts";
    const resolverPrompts: string[] = [];
    const flaky = (id: string) => `it.skip("flaky ${id}", () => {});\n`;
    const side = (id: string) => `${flaky(id)}it("${id}", () => {});\n`;
    const harness = createTeamHarness({
      script: (turn) =>
        reply(turn, [planned("one"), planned("two")], {
          worker: (current, taskId) =>
            writeFileSync(join(current.thread.worktree!.path, shared), side(taskId)),
          resolver: (current) => {
            resolverPrompts.push(current.prompt);
            writeFileSync(
              join(current.thread.worktree!.path, shared),
              `${side("one")}it.skip("two", () => {});\n`,
            );
          },
        }),
    });
    harness.repo.write(shared, 'it("base", () => {});\n');
    harness.repo.commit("add a shared test");

    const runId = await runTeam(harness, { requireFinalApproval: false });

    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.status).toBe("awaiting_final_approval");
    expect(run.heldForOwner?.join(" ")).toContain(
      `added a skip marker in ${shared}: it.skip("two", () => {});`,
    );
    expect(resolverPrompts[0]).toContain("binds your resolution too.\nShip it");
  });

  it("holds the run and marks the task when a resolver skips a test", async () => {
    const shared = "tests/shared.test.ts";
    const tasks = [planned("one"), planned("two")];
    const harness = createTeamHarness({
      script: (turn) =>
        reply(turn, tasks, {
          worker: (current, taskId) => {
            writeFileSync(
              join(current.thread.worktree!.path, shared),
              `it("${taskId}", () => {});\n`,
            );
          },
          resolver: (current) => {
            writeFileSync(
              join(current.thread.worktree!.path, shared),
              'it("one", () => {});\nit.skip("two", () => {});\n',
            );
          },
        }),
    });
    harness.repo.write(shared, 'it("base", () => {});\n');
    harness.repo.commit("add a shared test");

    const runId = await runTeam(harness, { requireFinalApproval: false });

    const run = harness.rig.store.getTeamRun(runId)!;
    expect(run.status).toBe("awaiting_final_approval");
    const marked = harness.rig.store.listTeamTasks(runId).filter((task) => task.escalation);
    expect(marked).toHaveLength(1);
    expect(marked[0]!.status).toBe("merged");
    expect(marked[0]!.escalation).toContain(`added a skip marker in ${shared}`);
    const second = harness.turns.filter((turn) => turn.thread.team?.role === "reviewer");
    expect(second).toHaveLength(1);
    expect(second[0]!.thread.profileId).not.toBe("claude-main");
  });
});
