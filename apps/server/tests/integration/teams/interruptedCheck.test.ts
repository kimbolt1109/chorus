import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let endCutOffCheck = (): void => undefined;

afterEach(async () => {
  const down = cleanupTeamHarnesses();
  endCutOffCheck();
  await down;
  removeTempDirs();
});

const BEFORE = '{"mode":"production"}\n';
const passing: CheckCommandRunner = {
  run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "ok" }),
};

/**
 * Starts a run whose check never ends in the folder `cutOff` picks, after it rewrote a committed
 * file and left output, and returns once it got there: the moment the server is killed.
 */
async function killedDuringCheck(cutOff: (cwd: string) => boolean) {
  let reached = (): void => undefined;
  const there = new Promise<void>((resolve) => (reached = resolve));
  const stopped = new Promise<void>((resolve) => (endCutOffCheck = resolve));
  let reviews = 0;
  const script = (turn: RecordedTurn) => {
    const role = turn.thread.team?.role;
    if (role === "conductor") {
      if (turn.prompt.includes("Write the summary")) return "Done.";
      return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
    }
    if (role === "reviewer") {
      reviews += 1;
      // Sent back once, so that the worker commits in the folder after the restart.
      if (reviews > 1) return fencedBlock("chorus-verdict", PASS);
      const issues = [{ severity: "major", description: "Rename it" }];
      return fencedBlock("chorus-verdict", { ...PASS, decision: "fail", score: 20, issues });
    }
    write(turn, "alpha.txt", `alpha ${turn.turnIndex}\n`);
    return result();
  };
  const harness = createTeamHarness({
    checkCommand: "npm test",
    script,
    checkRunner: {
      run: async (cwd, command) => {
        if (cutOff(cwd)) {
          writeFileSync(join(cwd, "settings.json"), '{"mode":"TEST"}\n');
          writeFileSync(join(cwd, "coverage.out"), "partial\n");
          reached();
          await stopped;
        }
        return { command, passed: true, exitCode: 0, tail: "ok" };
      },
    },
  });
  harness.repo.write("settings.json", BEFORE);
  harness.repo.commit("settings");
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 }),
  });
  await there;
  return {
    harness,
    run,
    restart: () => {
      const next = harness.rebuildService(script, { checkRunner: passing });
      next.recoverOnStartup();
      return next;
    },
    messages: () =>
      harness.rig.store.listTeamMessages(run.id, { limit: 100 }).map((message) => message.text),
    checkpoints: () => harness.repo.git("for-each-ref", "--format=%(refname)", "refs/chorus"),
  };
}

describe("a check that was cut off when the server died", () => {
  it.each([
    { where: "a task's folder", cutOff: (cwd: string) => !cwd.endsWith("integration") },
    { where: "the integration folder", cutOff: (cwd: string) => cwd.endsWith("integration") },
  ])("leaves none of its files on the merged branch after it ran in $where", async ({ cutOff }) => {
    const { harness, run, restart, messages, checkpoints } = await killedDuringCheck(cutOff);

    restart();
    const settled = await harness.waitForRun(
      run.id,
      (r) => r.status === "awaiting_final_approval",
      WAIT_MS,
    );

    const branch = settled.integrationBranch!;
    expect(harness.repo.git("ls-tree", "--name-only", branch).split("\n")).toEqual([
      "README.md",
      "alpha.txt",
      "settings.json",
    ]);
    expect(harness.repo.git("show", `${branch}:settings.json`)).toBe(BEFORE.trim());
    expect(checkpoints()).not.toMatch(/\/check$/m);
    const undone = messages().filter((text) => text.includes("cut off when Uriel stopped"));
    expect(undone).toHaveLength(1);
    expect(undone[0]).toContain("coverage.out, settings.json");
    const copy = /commit ([0-9a-f]{12})/.exec(undone[0]!)![1]!;
    expect(harness.repo.git("show", `${copy}:coverage.out`)).toBe("partial");
  });

  it("is still undone when git fails once at it, and is told of once", async () => {
    const { harness, run, restart, messages } = await killedDuringCheck((cwd) =>
      cwd.endsWith("integration"),
    );
    const { restoreCheckpoint } = harness.git;
    harness.git.restoreCheckpoint = async () => {
      harness.git.restoreCheckpoint = restoreCheckpoint;
      throw new Error("index.lock: File exists");
    };

    restart();
    const settled = await harness.waitForRun(
      run.id,
      (r) => r.status === "awaiting_final_approval",
      WAIT_MS,
    );

    const files = harness.repo.git("ls-tree", "--name-only", settled.integrationBranch!);
    expect(files.split("\n")).not.toContain("coverage.out");
    const undone = messages().filter((text) => text.includes("cut off when Uriel stopped"));
    expect(undone).toEqual([expect.stringMatching(/were put back.*commit [0-9a-f]{12}/)]);
  });
});
