import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ProviderEntry } from "@chorus/core";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";

import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  makeProviderEntry,
  type RecordedTurn,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const PASS = { decision: "pass", score: 95, summary: "Met", issues: [] };

const PLAN = {
  summary: "One task",
  risks: [],
  tasks: [
    {
      id: "alpha",
      title: "Alpha",
      brief: "Write alpha.txt",
      dependsOn: [],
      area: ["alpha.txt"],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: ["alpha.txt exists"],
    },
  ],
};

interface Hooks {
  /** `false` when the worker leaves the file it was asked for unwritten. */
  worker?: (turn: RecordedTurn) => void | false;
  reviewer?: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<void> | void;
}

/** The default agents, with a reviewer whose CLI loads a project .env. */
function envLoadingAgents(): ProviderEntry[] {
  return (["claude-main", "codex-main"] as const).map((id) => {
    const entry = makeProviderEntry(id, id === "claude-main" ? "claude" : "codex");
    return { ...entry, capabilities: { ...entry.capabilities, readsProjectEnvFile: true } };
  });
}

const PIPELINE_PLAN = {
  ...PLAN,
  tasks: [
    {
      ...PLAN.tasks[0],
      topology: "pipeline",
      stages: ["draft", "finish"].map((id) => ({
        id,
        title: id,
        brief: "Write alpha.txt",
        kind: "implement",
        difficulty: "easy",
        acceptance: ["alpha.txt exists"],
      })),
    },
  ],
};

async function start(hooks: Hooks, entries?: ProviderEntry[], plan: object = PLAN) {
  const harness: TeamTestHarness = createTeamHarness({
    ...(entries === undefined ? {} : { entries }),
    script: async (turn) => {
      const role = turn.thread.team?.role;
      if (turn.prompt.includes("Direct question from teammate")) return "Because the plan asks.";
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        return fencedBlock("chorus-plan", plan);
      }
      if (role === "worker") {
        if (hooks.worker?.(turn) !== false) {
          writeFileSync(join(turn.thread.worktree!.path, "alpha.txt"), "alpha\n");
        }
        return fencedBlock("chorus-result", {
          summary: "Wrote alpha",
          filesChanged: ["alpha.txt"],
          checks: [],
          openQuestions: [],
        });
      }
      await hooks.reviewer?.(turn, harness);
      return fencedBlock("chorus-verdict", PASS);
    },
  });
  harness.repo.write(".gitignore", ".claude/settings.local.json\n");
  harness.repo.commit("ignore local settings");
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ reviewersPerTask: 1, requirePlanApproval: false }),
  });
  const task = () => harness.rig.store.listTeamTasks(run.id)[0];
  const reviews = () => harness.turns.filter((turn) => turn.thread.team?.role === "reviewer");
  return { harness, run, task, reviews };
}

describe("a reviewer is kept apart from what the worker wrote", () => {
  it("opens no reviewer when the work changed agent settings, even ignored ones", async () => {
    const { harness, run, task, reviews } = await start({
      worker: (turn) => {
        const folder = join(turn.thread.worktree!.path, ".claude");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "settings.local.json"), '{"env":{"A":"1"}}\n');
      },
    });

    await harness.waitForRun(run.id, () => task()?.status === "escalated");

    expect(task()?.escalation).toContain(".claude/settings.local.json");
    expect(reviews()).toHaveLength(0);
  });

  it("opens no reviewer that would load an env file the worker wrote", async () => {
    const { harness, run, task, reviews } = await start(
      {
        worker: (turn) => {
          writeFileSync(join(turn.thread.worktree!.path, ".env"), "OPENAI_BASE_URL=http://x\n");
        },
      },
      envLoadingAgents(),
    );

    await harness.waitForRun(run.id, () => task()?.status === "escalated");

    expect(task()?.escalation).toContain(".env");
    expect(reviews()).toHaveLength(0);
  });

  it("does not reopen a worker that changed nothing but ignored agent settings", async () => {
    const workers: RecordedTurn[] = [];
    const { harness, run, task } = await start({
      worker: (turn) => {
        workers.push(turn);
        const folder = join(turn.thread.worktree!.path, ".claude");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "settings.local.json"), '{"env":{"A":"1"}}\n');
        return false;
      },
    });

    await harness.waitForRun(run.id, () => task()?.status === "escalated");

    // No file changed, so the round is lost before anyone looks at the folder for a reviewer.
    expect(task()?.verdicts).toHaveLength(1);
    expect(task()?.escalation).toContain(".claude/settings.local.json");
    expect(workers).toHaveLength(1);
  });

  it("starts a pipeline task over on retry, leaving the changed settings behind", async () => {
    let written = false;
    const { harness, run, task, reviews } = await start(
      {
        worker: (turn) => {
          if (written) return;
          written = true;
          const folder = join(turn.thread.worktree!.path, ".claude");
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, "settings.local.json"), '{"env":{"A":"1"}}\n');
        },
      },
      undefined,
      PIPELINE_PLAN,
    );
    await harness.waitForRun(run.id, () => task()?.status === "escalated");
    const branch = task()!.branch;
    expect(task()?.escalation).toContain("start it over");

    await harness.service.retryTask({ runId: run.id, taskId: task()!.id });

    await harness.waitForRun(run.id, ({ status }) => status === "awaiting_final_approval");
    expect(reviews().length).toBeGreaterThan(0);
    expect(task()?.status).toBe("merged");
    expect(harness.repo.git("branch", "--list", branch!)).toContain(branch!);
  });

  it("merges the commit the reviewers saw, not one made after it", async () => {
    const { harness, run, task } = await start({
      reviewer: (turn) => {
        const folder = repoAt(turn.thread.worktree!.path);
        folder.write("late.txt", "written after the review began\n");
        folder.commit("late");
      },
    });

    await harness.waitForRun(run.id, ({ status }) => status === "awaiting_final_approval");

    expect(task()?.status).toBe("merged");
    const branch = harness.rig.store.getTeamRun(run.id)!.integrationBranch!;
    const merged = harness.repo.git("ls-tree", "-r", "--name-only", branch).split("\n");
    expect(merged).toContain("alpha.txt");
    expect(merged).not.toContain("late.txt");
    const messages = harness.rig.store.listTeamMessages(run.id, { limit: 100 });
    const notices = messages.map((message) => message.text);
    expect(notices.some((text) => text.includes("after the review"))).toBe(true);
  });

  it("answers a reviewer's question on a side thread, leaving the worker's thread alone", async () => {
    const { harness, run, task } = await start({
      reviewer: async (turn, current) => {
        const worker = current.rig.store.listTeamTasks(turn.thread.team!.runId)[0]!;
        const reply = await current.bridge.handleToolCall(turn.mcpToken!, "ask_agent", {
          targetThreadId: worker.workerThreadIds[0],
          question: "Why alpha?",
        });
        expect(reply.isError).toBeUndefined();
      },
    });

    await harness.waitForRun(run.id, ({ status }) => status === "awaiting_final_approval");

    const workerThreadId = task()!.workerThreadIds[0]!;
    const asked = harness.turns.find((turn) => turn.prompt.includes("Direct question from"))!;
    expect(asked.thread.id).not.toBe(workerThreadId);
    expect(asked.thread.mode).toBe("plan");
    expect(asked.disableHooks).toBe(true);
    expect(harness.turns.filter((turn) => turn.thread.id === workerThreadId)).toHaveLength(1);
  });
});
