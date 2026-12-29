import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { copyEnvOnCheckout, fixerRig } from "./fixerRig.js";
import { REJECT } from "./panelRig.js";
import { agents, ALPHA, folderOf, PASS, result, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type TeamTestHarness,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

afterEach(async () => {
  await cleanupTeamHarnesses();
  removeTempDirs();
});

const NO_SPACE = "No space left on device";
const ENV = "A=1\n";

/** Lets git write nothing while `isFull` says so, as on a full disk. */
function fillDisk(git: TeamTestHarness["git"], isFull: () => boolean): void {
  for (const step of ["createCheckpoint", "restoreCheckpoint", "commitAll"] as const) {
    const real = git[step].bind(git) as (...args: unknown[]) => Promise<never>;
    const refusing = (...args: unknown[]) =>
      isFull()
        ? Promise.reject(new GitError(`git ${step} failed: fatal: write error: ${NO_SPACE}`))
        : real(...args);
    Object.assign(git, { [step]: refusing });
  }
}

const STAGES = ["draft", "polish"].map((id) => ({
  id,
  title: id,
  brief: `${id} alpha.txt`,
  acceptance: ["alpha.txt exists"],
  kind: "implement",
  difficulty: "easy",
}));

interface FullDiskRun {
  /** Files the check leaves beside built.out. */
  leaves?: Record<string, string>;
  /** How often the wait for room goes by before there is some. */
  waits: number;
  plan?: object;
}

/**
 * A run of one task in a project whose hook writes an ignored .env. From the end of its first check
 * on, which leaves files, the disk is full for a while.
 */
async function runWithFullDisk({ leaves = {}, waits, plan = {} }: FullDiskRun) {
  let isFull = false;
  let waited = 0;
  let checks = 0;
  let reviews = 0;
  const workersSaw: Array<{ env: string; hasBuilt: boolean }> = [];
  const harness = createTeamHarness({
    entries: agents().map((entry) => ({
      ...entry,
      capabilities: { ...entry.capabilities, readsProjectEnvFile: true },
    })),
    checkCommand: "npm test",
    sleep: async () => {
      if (isFull && (waited += 1) >= waits) isFull = false;
    },
    checkRunner: {
      run: async (cwd, command) => {
        checks += 1;
        const files = { "built.out": "made by the check\n", ...leaves };
        for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text);
        if (checks === 1) isFull = true;
        return { command, passed: true, exitCode: 0, tail: "ok" };
      },
    },
    script: (turn) => {
      const { role } = turn.thread.team!;
      if (role === "conductor") {
        if (turn.prompt.includes("Write the summary")) return "Done.";
        const tasks = [{ ...ALPHA, ...plan }];
        return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
      }
      if (role === "reviewer") {
        reviews += 1;
        return fencedBlock("chorus-verdict", reviews === 1 ? REJECT : PASS);
      }
      const folder = folderOf(turn);
      workersSaw.push({
        env: readFileSync(join(folder, ".env"), "utf8"),
        hasBuilt: existsSync(join(folder, "built.out")),
      });
      write(turn, "alpha.txt", `${readIfAny(join(folder, "alpha.txt"))}turn\n`);
      return result();
    },
  });
  const { git, project, repo, rig, service } = harness;
  copyEnvOnCheckout(repo);
  repo.commit("ignore");
  fillDisk(git, () => isFull);
  const run = await service.create({
    projectId: project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 }),
  });
  const tasks = () => rig.store.listTeamTasks(run.id);
  const task = () => tasks()[0]!;
  return {
    workersSaw,
    task,
    makeRoom: () => (isFull = false),
    retry: () => service.retryTask({ runId: run.id, taskId: task().id }),
    ended: async () => {
      const { integrationBranch, status } = await harness.waitForRun(
        run.id,
        ({ status: now }) =>
          now === "awaiting_final_approval" || tasks().some((t) => t.status === "escalated"),
        WAIT_MS,
      );
      return { status, branch: integrationBranch! };
    },
    show: (at: string) => repo.git("show", at),
    filesOn: (branch: string) => repo.git("ls-tree", "--name-only", branch).split("\n"),
    messages: () => rig.store.listTeamMessages(run.id, { limit: 100 }).map(({ text }) => text),
  };
}

function readIfAny(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

describe("what a check left while the disk was full", () => {
  it.each<{ what: string; leaves: Record<string, string> }>([
    { what: "a new file", leaves: {} },
    { what: "another .env than the project's own", leaves: { ".env": "A=test\n" } },
  ])("is put back before anybody goes on in the folder: $what", async ({ leaves }) => {
    const run = await runWithFullDisk({ leaves, waits: 3 });

    const { status, branch } = await run.ended();

    expect(run.task().escalation).toBeNull();
    expect(status).toBe("awaiting_final_approval");
    expect(run.filesOn(branch)).not.toContain("built.out");
    expect(run.workersSaw).toEqual([
      { env: ENV, hasBuilt: false },
      { env: ENV, hasBuilt: false },
    ]);
    const told = run.messages().filter((text) => text.includes("were put back"));
    expect(told.filter((text) => text.startsWith('Task "alpha"'))).toHaveLength(2);
  });

  it.each([
    { how: "solo", plan: {}, turns: 1 },
    { how: "pipeline", plan: { topology: "pipeline", stages: STAGES }, turns: 2 },
  ])("stops the $how task when it stays, and a retry goes on from the work", async (given) => {
    const { plan, turns } = given;
    const run = await runWithFullDisk({ leaves: { ".env": "A=test\n" }, waits: Infinity, plan });

    await run.ended();

    const { branch, checkLeft, escalation, status } = run.task();
    expect({ checkLeft, status }).toEqual({ checkLeft: true, status: "escalated" });
    expect(escalation).toContain(NO_SPACE);
    expect(escalation).toMatch(/alpha-(a1|pipe)-/);
    expect(escalation).toContain(`stays on branch ${branch}`);
    expect(escalation).not.toContain("Agent settings");
    expect(run.workersSaw).toHaveLength(turns);

    run.makeRoom();
    await run.retry();
    const settled = await run.ended();

    expect(run.task().escalation).toBeNull();
    expect(settled.status).toBe("awaiting_final_approval");
    expect(run.filesOn(settled.branch)).not.toContain("built.out");
    expect(run.task().checkLeft).toBeUndefined();
    const allTurns = run.workersSaw.map(() => "turn").join("\n");
    expect(run.show(`${settled.branch}:alpha.txt`)).toBe(allTurns);
    expect(run.workersSaw[turns]).toEqual({ env: ENV, hasBuilt: false });
  });
});

describe("what a check left in the integration folder", () => {
  /** Its check fails and leaves built.out, while git can write nothing for `isFull`. */
  const rigOf = async (isFull: () => boolean) => {
    const rig = await fixerRig({
      fixer: (folder) => folder.put("fix.txt", "fixed\n"),
      check: (cwd) => {
        writeFileSync(join(cwd, "built.out"), "made by the check\n");
        return { passed: existsSync(join(cwd, "fix.txt")), timedOut: false };
      },
      sleep: async () => undefined,
    });
    fillDisk(rig.git, isFull);
    return rig;
  };

  it("is put back before a fixer works there, or the fixer is not started", async () => {
    let refusals = 0;
    let isFull = true;
    const rig = await rigOf(() => isFull && (refusals += 1) > 1);

    await expect(rig.repair()).rejects.toThrow(NO_SPACE);
    expect(rig.prompts).toEqual([]);
    expect(rig.tip()).toBe(rig.before);

    isFull = false;
    await expect(rig.repair()).resolves.toMatchObject({ passed: true });
    expect(rig.onBranch()).toContain("fix.txt");
    expect(rig.onBranch()).not.toContain("built.out");
  });

  it("keeps the next task from being merged until it is put back", async () => {
    let refusals = 0;
    let isFull = true;
    const rig = await rigOf(() => isFull && (refusals += 1) > 1);

    await rig.merge("one");
    await expect(rig.merge("two")).rejects.toThrow(NO_SPACE);
    expect(rig.onBranch()).not.toContain("two.txt");

    isFull = false;
    await rig.merge("three");
    expect(rig.onBranch()).toEqual(expect.arrayContaining(["one.txt", "three.txt"]));
    expect(rig.folder.exists("built.out")).toBe(false);
  });
});
