import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { ALPHA, folderOf, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const QUESTION = "a teammate's question";

describe("a turn that begins while the files are put back after a check", () => {
  it.each([
    ["a task's folder", (cwd: string) => !cwd.endsWith("integration")],
    ["the integration folder", (cwd: string) => cwd.endsWith("integration")],
  ])("waits for that, so nothing it writes is taken away, in %s", async (_, isThere) => {
    const steps: string[] = [];
    let asked: Promise<unknown> | null = null;
    const harness: TeamTestHarness = createTeamHarness({
      checkCommand: "npm test",
      checkRunner: {
        run: async (cwd, command) => {
          writeFileSync(join(cwd, "coverage.out"), "1\n");
          return { command, passed: true, exitCode: 0, tail: "ok" };
        },
      },
      script: (turn) => {
        const role = turn.thread.team!.role;
        if (turn.prompt.includes(QUESTION)) {
          steps.push("the turn begins");
          write(turn, "answer.txt");
          return "Because.";
        }
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "Done.";
          return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
        }
        if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
        write(turn, "alpha.txt");
        return result();
      },
    });
    const { createCheckpoint, restoreCheckpoint } = { ...harness.git };
    const ask = (cwd: string): Promise<unknown> => {
      const worker = harness.createdThreads.find(({ team }) => team?.role === "worker")!;
      const helper = harness.threads.createTeamThread({
        ...worker,
        projectId: harness.project.id,
        worktree: { path: cwd, branch: "any", baseRef: "HEAD" },
        team: worker.team!,
      });
      return harness.threads.runTeamTurn(helper.id, { text: QUESTION, attachments: [] });
    };
    harness.git.createCheckpoint = async (cwd, name, ...rest) => {
      const commit = await createCheckpoint(cwd, name, ...rest);
      if (name.includes("/replaced-") && isThere(cwd)) asked ??= ask(cwd);
      return commit;
    };
    harness.git.restoreCheckpoint = async (cwd, name) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const done = await restoreCheckpoint(cwd, name);
      if (isThere(cwd)) steps.push("the files are back");
      return done;
    };

    const run = await harness.service.create({
      projectId: harness.project.id,
      goal: "Ship alpha",
      options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 }),
    });
    await harness.waitForRun(run.id, (r) => r.status === "awaiting_final_approval", WAIT_MS);
    await asked;

    expect(steps.slice(0, 2)).toEqual(["the files are back", "the turn begins"]);
    const asking = harness.turns.find(({ prompt }) => prompt.includes(QUESTION))!;
    expect(isThere(folderOf(asking))).toBe(true);
  });
});
