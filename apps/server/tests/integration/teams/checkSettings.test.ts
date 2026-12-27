import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, ALPHA, folderOf, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  AGY_REF,
  CLAUDE_REF,
  cleanupTeamHarnesses,
  CODEX_REF,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const LOCAL_SETTINGS = ".claude/settings.local.json";
const isIntegration = (cwd: string) => cwd.endsWith("integration");

interface Scripted {
  /** The ignored settings file that the check leaves, as `cp .env.example .env && npm test` does. */
  leaves: string;
  tasks: string[];
  reviewersPerTask: number;
  worker?: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<void> | void;
  /** The check of the integration folder fails until fix.txt is there. */
  needsFix?: boolean;
}

/** A run with an account whose CLI loads the project .env, although nobody has to use it. */
async function runWithCheck({ leaves, tasks, reviewersPerTask, worker, needsFix }: Scripted) {
  const harness: TeamTestHarness = createTeamHarness({
    entries: agents().map((entry) => ({
      ...entry,
      capabilities: {
        ...entry.capabilities,
        readsProjectEnvFile: entry.profile.id === AGY_REF.profileId,
      },
    })),
    checkCommand: "npm test",
    checkRunner: {
      run: async (cwd, command) => {
        mkdirSync(join(cwd, ".claude"), { recursive: true });
        writeFileSync(join(cwd, leaves), "{}\n");
        const isBroken = needsFix === true && isIntegration(cwd);
        const passed = !isBroken || existsSync(join(cwd, "fix.txt"));
        return { command, passed, exitCode: passed ? 0 : 1, tail: passed ? "ok" : "FAIL" };
      },
    },
    script: async (turn) => {
      const { role, taskId } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const planned = tasks.map((id) => ({ ...ALPHA, id, title: id, area: [`${id}.txt`] }));
        return fencedBlock("chorus-plan", { summary: "p", risks: [], tasks: planned });
      }
      if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
      if (role === "fixer") write(turn, "fix.txt");
      else if (role === "resolver") write(turn, "shared.txt", "one and two\n");
      else {
        await worker?.(turn, harness);
        write(turn, `${taskId}.txt`);
      }
      return result();
    },
  });
  harness.repo.write(".gitignore", `.env\n${LOCAL_SETTINGS}\n`);
  harness.repo.commit("ignore");
  const row = [CLAUDE_REF, AGY_REF];
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      reviewersPerTask,
      routing: {
        easy: row,
        medium: [CLAUDE_REF],
        hard: [CLAUDE_REF],
        hardest: [CLAUDE_REF],
        reviewers: [CODEX_REF],
        judges: [CODEX_REF],
      },
    }),
  });
  const ended = await harness.waitForRun(
    run.id,
    ({ status }) => {
      const stopped = harness.rig.store.listTeamTasks(run.id).some((t) => t.status === "escalated");
      return ["awaiting_final_approval", "failed"].includes(status) || stopped;
    },
    WAIT_MS,
  );
  const roles = harness.turns.map(({ thread }) => thread.team!.role);
  return {
    ended,
    escalations: harness.rig.store.listTeamTasks(run.id).map(({ escalation }) => escalation),
    turnsOf: (role: string) => roles.filter((other) => other === role).length,
    onBranch: () =>
      harness.repo.git("ls-tree", "-r", "--name-only", ended.integrationBranch!).split("\n"),
  };
}

describe("agent settings that the project's own check leaves behind", () => {
  it("do not keep the fixer of a failing check out of the folder", async () => {
    const run = await runWithCheck({
      leaves: LOCAL_SETTINGS,
      tasks: ["one"],
      reviewersPerTask: 1,
      needsFix: true,
    });

    expect(run.ended).toMatchObject({ status: "awaiting_final_approval", failure: null });
    expect(run.turnsOf("fixer")).toBe(1);
    expect(run.onBranch()).toContain("fix.txt");
  });

  it("are not held against the resolver of a conflict", async () => {
    const run = await runWithCheck({
      leaves: ".env",
      tasks: ["one", "two"],
      reviewersPerTask: 1,
      worker: async (turn, harness) => {
        const { runId, taskId } = turn.thread.team!;
        if (taskId === "two") {
          await harness.waitForTask(runId, "one", (t) => t.status === "merged", WAIT_MS);
        }
        writeFileSync(join(folderOf(turn), "shared.txt"), `${taskId}\n`);
      },
    });

    expect(run.escalations).toEqual([null, null]);
    expect(run.turnsOf("resolver")).toBe(1);
    expect(run.onBranch()).toEqual(expect.arrayContaining(["one.txt", "shared.txt", "two.txt"]));
  });

  it("do not stop a finished task that nobody reviews", async () => {
    const run = await runWithCheck({ leaves: ".env", tasks: ["one"], reviewersPerTask: 0 });

    expect(run.escalations).toEqual([null]);
    expect(run.onBranch()).toContain("one.txt");
  });
});
