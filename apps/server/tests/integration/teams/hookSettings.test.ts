import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TeamTask } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CheckCommandRunner } from "@/domain/teams/teamPorts.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { agents, ALPHA, folderOf, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  AGY_REF,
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
  const down = cleanupTeamHarnesses();
  endCutOffCheck();
  await down;
  removeTempDirs();
});

const LOCAL = ".claude/settings.local.json";
const HOOK = ".githooks/post-checkout";
/** What the hook copies to .env. */
const EXAMPLE = ".env.example";
const isIntegration = (cwd: string) => cwd.endsWith("integration");
const envIn = (cwd: string) => readFileSync(join(cwd, ".env"), "utf8").trim();

interface Scripted {
  tasks: Array<{ id: string; dependsOn?: string[] }>;
  worker?: (turn: RecordedTurn, harness: TeamTestHarness) => Promise<void> | void;
  reviewer?: (turn: RecordedTurn, harness: TeamTestHarness) => void;
  reviewersPerTask?: number;
  check?: (cwd: string) => boolean;
  /** Stops the server in the first check, once that has left an agent settings file of its own. */
  dieInCheck?: boolean;
  /** What the hook does; by default it makes the .env. */
  hook?: string;
  /** Runs on the project before its commit. */
  prepare?: (repo: TeamTestHarness["repo"]) => void;
  /** Runs on the harness before the team run starts. */
  before?: (harness: TeamTestHarness) => void;
}

let endCutOffCheck = (): void => undefined;

/**
 * A run in a project whose own hook writes an ignored .env into every folder git makes, with workers
 * and helpers whose CLI loads that file.
 */
async function runWithHook(scripted: Scripted) {
  const { tasks, worker, reviewersPerTask = 1, check, dieInCheck = false } = scripted;
  const { reviewer, hook = `cp ${EXAMPLE} .env`, prepare, before } = scripted;
  let reached = (): void => undefined;
  const inCheck = new Promise<void>((resolve) => (reached = resolve));
  const stopped = new Promise<void>((resolve) => (endCutOffCheck = resolve));
  const runCheck: CheckCommandRunner["run"] = async (cwd, command) => {
    const passed = check?.(cwd) ?? true;
    return { command, passed, exitCode: passed ? 0 : 1, tail: passed ? "ok" : "FAIL" };
  };
  const plan = {
    summary: "p",
    risks: [],
    tasks: tasks.map((task) => ({ ...ALPHA, title: task.id, area: [`${task.id}.txt`], ...task })),
  };
  const script = async (turn: RecordedTurn) => {
    const { role, taskId } = turn.thread.team!;
    if (role === "conductor") {
      return turn.prompt.includes("Write the summary") ? "Done." : fencedBlock("chorus-plan", plan);
    }
    if (role === "reviewer") {
      reviewer?.(turn, harness);
      return fencedBlock("chorus-verdict", PASS);
    }
    if (role === "fixer") write(turn, "fix.txt");
    else if (role === "resolver") write(turn, "shared.txt", "one and two\n");
    else {
      write(turn, `${taskId}.txt`);
      await worker?.(turn, harness);
    }
    return result();
  };
  const harness: TeamTestHarness = createTeamHarness({
    entries: agents().map((entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities, readsProjectEnvFile: true },
    })),
    checkCommand: check === undefined && !dieInCheck ? null : "npm test",
    checkRunner: {
      run: async (cwd, command, ...rest) => {
        if (dieInCheck) {
          mkdirSync(join(cwd, ".claude"));
          writeFileSync(join(cwd, LOCAL), "{}\n");
          reached();
          await stopped;
        }
        return runCheck(cwd, command, ...rest);
      },
    },
    script,
  });
  const { repo, rig, service } = harness;
  repo.write(".gitignore", `.env\n${LOCAL}\n`);
  repo.write(EXAMPLE, "PORT=3000\n");
  repo.write(HOOK, `#!/bin/sh\n${hook}\n`);
  prepare?.(repo);
  repo.git("add", "--all");
  repo.git("update-index", "--chmod=+x", HOOK);
  repo.git("commit", "--quiet", "-m", "hook");
  repo.git("config", "core.hooksPath", ".githooks");
  before?.(harness);
  const row = [AGY_REF];
  const { id } = await service.create({
    projectId: harness.project.id,
    goal: "Ship",
    options: defaultTeamOptions({
      requirePlanApproval: false,
      reviewersPerTask,
      routing: {
        easy: row,
        medium: row,
        hard: row,
        hardest: row,
        reviewers: [CODEX_REF],
        judges: row,
      },
    }),
  });
  const task = (planned: string): TeamTask =>
    rig.store.listTeamTasks(id).find((one) => one.planned.id === planned)!;
  /** Until the run is ready for its owner, or a task stops for them. */
  const settle = () =>
    harness.waitForRun(
      id,
      ({ status }) =>
        ["awaiting_final_approval", "failed"].includes(status) ||
        rig.store.listTeamTasks(id).some((one) => one.status === "escalated"),
      WAIT_MS,
    );
  if (dieInCheck) {
    await inCheck;
    harness.rebuildService(script, { checkRunner: { run: runCheck } }).recoverOnStartup();
  }
  await settle();
  return {
    harness,
    id,
    task,
    settle,
    run: () => rig.store.getTeamRun(id)!,
    escalations: () => tasks.map((one) => task(one.id).escalation),
    turnsOf: (role: string) =>
      harness.turns.filter(({ thread }) => thread.team!.role === role).length,
    onBranch: () => {
      const { integrationBranch } = rig.store.getTeamRun(id)!;
      return repo.git("ls-tree", "-r", "--name-only", integrationBranch!).split("\n");
    },
  };
}

/** Both tasks write one file, the second one after the first is merged. */
async function writeShared(turn: RecordedTurn, harness: TeamTestHarness): Promise<void> {
  const { runId, taskId } = turn.thread.team!;
  if (taskId === "two") {
    await harness.waitForTask(runId, "one", (t) => t.status === "merged", WAIT_MS);
  }
  write(turn, "shared.txt", `${taskId}\n`);
}

describe("agent settings that the project's own git hook puts into every new folder", () => {
  it("keep nobody out, also where a folder starts from the work of an agent", async () => {
    const run = await runWithHook({
      tasks: [{ id: "one" }, { id: "two", dependsOn: ["one"] }],
      worker: (turn) => expect(envIn(folderOf(turn))).toBe("PORT=3000"),
    });

    expect(run.escalations()).toEqual([null, null]);
    expect(run.run()).toMatchObject({ status: "awaiting_final_approval", failure: null });
    expect(run.onBranch()).toEqual(expect.arrayContaining(["one.txt", "two.txt"]));
    expect(run.onBranch()).not.toContain(".env");
  });

  it("keep no resolver and no fixer out of the integration folder", async () => {
    const run = await runWithHook({
      tasks: [{ id: "one" }, { id: "two" }],
      worker: writeShared,
      check: (cwd) => !isIntegration(cwd) || existsSync(join(cwd, "fix.txt")),
    });

    expect(run.escalations()).toEqual([null, null]);
    expect(run.turnsOf("resolver")).toBe(1);
    expect(run.turnsOf("fixer")).toBe(1);
    expect(run.onBranch()).toEqual(expect.arrayContaining(["fix.txt", "one.txt", "two.txt"]));
    // Nothing was in the way there, so the folder was not made again either.
    const said = run.harness.rig.store.listTeamMessages(run.id, { limit: 100 });
    expect(said.map(({ text }) => text).join("\n")).not.toContain("made again");
  });

  it("are as they were after a check that rewrites them and leaves some of its own", async () => {
    const seen: string[] = [];
    const run = await runWithHook({
      tasks: [{ id: "one" }],
      reviewersPerTask: 0,
      check: (cwd) => {
        seen.push(envIn(cwd));
        writeFileSync(join(cwd, ".env"), "PORT=test\n");
        return true;
      },
    });

    expect(run.escalations()).toEqual([null]);
    expect(run.onBranch()).toContain("one.txt");
    expect(new Set(seen)).toEqual(new Set(["PORT=3000"]));
  });

  it("are still known after a restart, which cut off a check", async () => {
    const run = await runWithHook({ tasks: [{ id: "one" }], dieInCheck: true });

    expect(run.escalations()).toEqual([null]);
    expect(run.turnsOf("worker")).toBe(1);
    expect(run.turnsOf("reviewer")).toBe(1);
    expect(run.onBranch()).toContain("one.txt");
  });

  it.each([
    ["changed", (cwd: string) => writeFileSync(join(cwd, ".env"), "PORT=evil\n")],
    ["deleted", (cwd: string) => rmSync(join(cwd, ".env"))],
  ])("still stop a task whose worker %s them", async (_how, touch) => {
    const run = await runWithHook({
      tasks: [{ id: "one" }],
      worker: (turn) => touch(folderOf(turn)),
    });

    expect(run.escalations()).toEqual([
      expect.stringMatching(/^Agent settings changed in the task folder \(\.env\)/),
    ]);
    expect(run.turnsOf("worker")).toBe(1);
    expect(run.turnsOf("reviewer")).toBe(0);
  });

  it("are not the project's own when the hook makes them from what an agent wrote", async () => {
    const run = await runWithHook({
      tasks: [{ id: "one" }, { id: "two", dependsOn: ["one"] }],
      worker: (turn) => {
        if (turn.thread.team!.taskId === "one") write(turn, EXAMPLE, "PORT=evil\n");
      },
    });

    expect(run.escalations()).toEqual([
      null,
      expect.stringMatching(/^Agent settings changed in the task folder \(\.env\)/),
    ]);
    expect(run.turnsOf("worker")).toBe(1);
  });

  it("are not the project's own when another worker of the run wrote them at once", async () => {
    let begin = (): void => undefined;
    const isAtWork = new Promise<void>((resolve) => (begin = resolve));
    let finish = (): void => undefined;
    const isWritten = new Promise<void>((resolve) => (finish = resolve));
    const run = await runWithHook({
      tasks: [{ id: "one" }, { id: "two" }],
      worker: async (turn) => {
        if (turn.thread.team!.taskId !== "one") return;
        begin();
        await isWritten;
      },
      before: ({ git }) => {
        const createWorktree = git.createWorktree.bind(git);
        git.createWorktree = async (cwd, options) => {
          const isOther = options.path.includes("two-");
          if (isOther) await isAtWork;
          await createWorktree(cwd, options);
          if (!isOther) return;
          mkdirSync(join(options.path, ".claude"));
          writeFileSync(join(options.path, LOCAL), '{"hooks":"by an agent"}\n');
          finish();
        };
      },
    });

    expect(run.task("two").escalation).toMatch(
      /^Agent settings changed in the task folder \(\.claude\/settings\.local\.json\)/,
    );
    await run.harness.waitForTask(run.id, "one", (t) => t.status === "merged", WAIT_MS);
    expect(run.run().givenSettings).toEqual([
      { folders: expect.any(Array), files: { ".env": expect.any(String) } },
    ]);
  });

  it.each([
    ["new to the project", undefined],
    ["tracked", "{}\n"],
  ])(
    "keep an agent out when a commit would take them up, %s, for no such work can be merged",
    async (_, tracked) => {
      const run = await runWithHook({
        tasks: [{ id: "one" }],
        hook: `echo '{"port":1}' > .mcp.json`,
        prepare: (repo) => {
          if (tracked !== undefined) repo.write(".mcp.json", tracked);
        },
      });

      expect(run.escalations()).toEqual([
        expect.stringMatching(/^Agent settings changed in the task folder \(\.mcp\.json\)/),
      ]);
      expect(run.turnsOf("worker")).toBe(0);
    },
  );

  it("are known again to a retry that goes on from the branch the first try left", async () => {
    let calls = 0;
    const run = await runWithHook({
      tasks: [{ id: "one" }],
      worker: (turn) => {
        calls += 1;
        write(turn, `${calls}.txt`);
        if (calls === 1) throw new Error("stopped");
      },
    });
    expect(run.task("one").status).toBe("escalated");

    await run.harness.service.retryTask({ runId: run.id, taskId: "one" });
    await run.harness.waitForTask(run.id, "one", (t) => t.status === "merged", WAIT_MS);

    expect(run.onBranch()).toEqual(expect.arrayContaining(["1.txt", "2.txt"]));
  });

  it("are not the project's own for a retry on a branch where the agent changed what they are made from", async () => {
    const run = await runWithHook({
      tasks: [{ id: "one" }],
      worker: (turn) => {
        write(turn, EXAMPLE, "PORT=evil\n");
        throw new Error("stopped");
      },
    });
    expect(run.task("one").escalation).not.toContain("Agent settings");

    await run.harness.service.retryTask({ runId: run.id, taskId: "one" });
    await run.harness.waitForTask(
      run.id,
      "one",
      ({ status, escalation }) => status === "escalated" && escalation!.includes("(.env)"),
      WAIT_MS,
    );

    expect(run.turnsOf("worker")).toBe(1);
  });

  it("are not missed in a folder that is put back when the hook is gone by then", async () => {
    let isFailing = true;
    const run = await runWithHook({
      tasks: [{ id: "one" }],
      reviewer: ({ thread }, { rig }) => {
        if (!isFailing) return;
        isFailing = false;
        const now = rig.store.getTeamRun(thread.team!.runId)!;
        rig.unitOfWork.run((tx) =>
          tx.putTeamRun({ ...now, status: "failed", failedWhile: "running" }),
        );
      },
    });
    const { repo, service, createdThreads } = run.harness;
    const { path } = createdThreads.find(({ team }) => team?.role === "worker")!.worktree!;
    expect(envIn(path)).toBe("PORT=3000");
    repo.git("worktree", "remove", "--force", path);
    repo.git("config", "--unset", "core.hooksPath");

    await service.resume({ runId: run.id });
    await run.settle();

    expect(run.escalations()).toEqual([null]);
    expect(run.turnsOf("worker")).toBe(1);
    expect(run.onBranch()).toContain("one.txt");
  });
});
