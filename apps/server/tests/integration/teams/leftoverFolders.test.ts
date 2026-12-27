import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDirs, repoAt } from "@tests/support/gitRepo.js";
import { leaveHalfMade } from "@tests/support/halfMade.js";

import { busyTurns, quitDuring } from "./restartRig.js";
import { agents, ALPHA, folderOf, PASS, result, startRun, WAIT_MS, write } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
  type RecordedTurn,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });

let letTheDeadGo = (): void => undefined;

afterEach(async () => {
  letTheDeadGo();
  await cleanupTeamHarnesses();
  removeTempDirs();
});

function script(turn: RecordedTurn) {
  const role = turn.thread.team?.role;
  if (role === "conductor") {
    if (turn.prompt.includes("Write the summary")) return "Done.";
    return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks: [ALPHA] });
  }
  if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
  write(turn, "alpha.txt");
  return result();
}

/** Uriel dies right after git has made, or half made, the first folder of the task; a new one starts. */
async function dieWhileMaking(folderName: string, isHalfMade: boolean) {
  const harness = createTeamHarness({ entries: agents(), script });
  const real = harness.git.createWorktree.bind(harness.git);
  let died = (): void => undefined;
  const dead = new Promise<void>((resolve) => (died = resolve));
  const over = new Promise<void>((resolve) => (letTheDeadGo = resolve));
  harness.git.createWorktree = async (cwd, options) => {
    await real(cwd, options);
    if (!options.path.includes(folderName)) return;
    harness.git.createWorktree = real;
    if (isHalfMade) leaveHalfMade(options.path, "README.md");
    died();
    await over;
    throw new Error("dead");
  };
  const run = await harness.service.create({
    projectId: harness.project.id,
    goal: "Ship alpha",
    options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 }),
  });
  await dead;
  const next = harness.rebuildService(script);
  next.recoverOnStartup();
  const waiting = await harness.waitForRun(
    run.id,
    (r) => r.status === "awaiting_final_approval",
    WAIT_MS,
  );
  const folder = join(harness.worktreesDir, `team-${run.id}`);
  return {
    harness,
    next,
    run: waiting,
    left: () => (existsSync(folder) ? readdirSync(folder) : []),
    messages: () =>
      harness.rig.store.listTeamMessages(run.id, { limit: 100 }).map(({ text }) => text),
  };
}

describe("a task folder that was made when Uriel died, and that nothing names", () => {
  it.each([
    ["merge", "whole", false],
    ["cancel", "whole", false],
    ["merge", "half made", true],
    ["cancel", "half made", true],
  ] as const)("goes with the run on %s, %s, and so does its branch", async (end, _, isHalfMade) => {
    const { harness, next, run, left, messages } = await dieWhileMaking("alpha-a1", isHalfMade);

    if (end === "merge") await next.finish({ runId: run.id, action: "merge" });
    else await next.cancel({ runId: run.id });

    expect(left()).toEqual([]);
    expect(harness.repo.git("worktree", "list").split("\n")).toHaveLength(1);
    const kept = end === "merge" ? [] : [run.integrationBranch!];
    const branches = harness.repo.git("branch", "--list", "chorus/*", "--format=%(refname:short)");
    const named = harness.rig.store.listTeamTasks(run.id).map(({ branch }) => branch);
    expect(branches.split("\n").filter((name) => name !== "" && !named.includes(name))).toEqual(
      kept,
    );
    expect(messages().filter((text) => text.includes("kept in commit"))).toEqual([]);
  });
});

describe("a worktree that an agent made for itself in the run's folder", () => {
  it.each(["merge", "cancel"] as const)(
    "goes with the run on %s, and its commits on no branch stay in a copy",
    async (end) => {
      let commit = "";
      const run = await startRun({
        worker: (turn) => {
          const mine = join(dirname(folderOf(turn)), "mine");
          repoAt(folderOf(turn)).git("worktree", "add", "--quiet", "--detach", mine);
          repoAt(mine).write("tried.txt", "an hour of work\n");
          commit = repoAt(mine).commit("tried here");
          write(turn, "alpha.txt");
          return result();
        },
      });
      await run.settle();
      const { repo, service, worktreesDir } = run.harness;

      if (end === "merge") await service.finish({ runId: run.run.id, action: "merge" });
      else await service.cancel({ runId: run.run.id });

      expect(existsSync(join(worktreesDir, `team-${run.run.id}`, "mine"))).toBe(false);
      const [, copy] = /Folder mine: .* no branch .* kept in commit (\w+)/.exec(run.messages())!;
      expect(repo.git("show", `${copy}:tried.txt`)).toBe("an hour of work");
      expect(repo.git("rev-parse", `${copy}^`)).toBe(commit);
      expect(repo.git("for-each-ref", "--contains", commit, "--format=%(refname)")).not.toBe("");
    },
  );
});

describe("a folder that git was stopped in the middle of making", () => {
  it("is made again when it is the one the run's work is merged in", async () => {
    const { harness, run } = await dieWhileMaking("integration", true);

    expect(harness.repo.git("ls-tree", "--name-only", run.integrationBranch!).split("\n")).toEqual([
      "README.md",
      "alpha.txt",
    ]);
  });

  it("is not taken for the work of a task", async () => {
    const stopping = busyTurns(1);
    const started = await quitDuring(
      stopping,
      {
        worker: (turn) => {
          write(turn, "alpha.txt");
          repoAt(folderOf(turn)).commit("the worker's own commit");
          return stopping.stay();
        },
      },
      { reviewersPerTask: 0 },
    );
    const { store } = started.harness.rig;
    leaveHalfMade(store.getThread(started.cut.activeThreadId!)!.worktree!.path, "README.md");

    started.restart({ worker: () => result() });

    expect(await started.settled()).toEqual(["README.md", "alpha.txt"]);
    expect(started.messages().join("\n")).not.toContain("its folder was kept");
  });
});
