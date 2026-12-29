import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanUpMergedRun } from "@/domain/teams/mergedRunCleanup.js";
import { keepLeftFiles } from "@/domain/teams/taskFolders.js";
import { ThreadGitActions } from "@/domain/threads/threadGitActions.js";
import { aProject, aRun, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";
import { createStreamRig, type StreamRig } from "@tests/support/streams.js";

import { ALPHA, folderOf, PASS, result } from "./retryRig.js";
import {
  cleanupTeamHarnesses,
  createTeamHarness,
  defaultTeamOptions,
  fencedBlock,
} from "./teamHarness.js";

vi.setConfig({ testTimeout: 240_000 });

function branches(repo: TempRepo): string[] {
  return repo.git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
}

function checkpoints(repo: TempRepo): string[] {
  const listed = repo.git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/chorus");
  return listed.split("\n").filter(Boolean);
}

describe("the clean-up after a merged run", () => {
  const git = createWorkspaceForTests();
  const run = aTeamRun({
    id: "run-1",
    status: "completed",
    baseBranch: "main",
    integrationBranch: "chorus/team",
  });
  let repo: TempRepo;
  let rig: StreamRig;
  let worktreesDir: string;

  beforeEach(() => {
    repo = createRepo();
    rig = createStreamRig();
    worktreesDir = createTempDir("chorus merged wt ");
    mkdirSync(join(worktreesDir, "team-run-1"));
    rig.unitOfWork.run((tx) => {
      tx.putProject(aProject({ path: repo.dir }));
      tx.putTeamRun(run);
    });
  });
  afterEach(removeTempDirs);

  function clean(): Promise<void> {
    const { logger } = recordingLogger();
    return cleanUpMergedRun({ ...rig, git, worktreesDir, logger }, run, repo.dir);
  }

  /** A branch with one commit of its own, merged into main or not. */
  function branch(name: string, merged: boolean): void {
    repo.git("checkout", "--quiet", "-b", name, "main");
    repo.write(`${name.replaceAll("/", " ")}.txt`, "1\n");
    repo.commit(name);
    repo.git("checkout", "--quiet", "main");
    if (merged) repo.git("merge", "--quiet", "--no-ff", "-m", `merge ${name}`, name);
  }

  function attempt(id: string, name: string, path = join(worktreesDir, "gone", id)): void {
    const worktree = { path, branch: name, baseRef: "main" };
    const team = { runId: run.id, taskId: "one", role: "worker" as const };
    rig.unitOfWork.run((tx) => tx.putThread(aThread({ id, worktree, team })));
  }

  it("deletes its merged branches, and keeps unmerged ones and those of others", async () => {
    branch("chorus/team", true);
    branch("chorus/winner", true);
    branch("chorus/loser", false);
    branch("chorus/another-run", true);
    branch("mine", true);
    attempt("w1", "chorus/winner");
    attempt("w2", "chorus/loser");
    attempt("w3", "mine");
    rig.unitOfWork.run((tx) =>
      tx.putTeamTask(aTeamTask({ runId: run.id, branch: "chorus/winner" })),
    );

    await clean();

    expect(branches(repo)).toEqual(["chorus/another-run", "chorus/loser", "main", "mine"]);
    expect(existsSync(join(worktreesDir, "team-run-1"))).toBe(false);
  });

  it("keeps a branch whose worktree was kept, and the folder with it", async () => {
    branch("chorus/team", true);
    branch("chorus/open", true);
    const path = join(worktreesDir, "team-run-1", "open");
    repo.git("worktree", "add", "--quiet", path, "chorus/open");
    repoAt(path).write("unsaved.txt", "1\n");
    attempt("w1", "chorus/open", path);

    await clean();

    expect(branches(repo)).toEqual(["chorus/open", "main"]);
    expect(existsSync(join(path, "unsaved.txt"))).toBe(true);
  });

  it("deletes the checkpoints of the run and its turns, and no others", async () => {
    attempt("w1", "chorus/winner");
    const names = ["team/run-1/one/check", "team/run-10/one/check", "w1/turn", "w10/turn"];
    for (const name of names) await git.createCheckpoint(repo.dir, name, name);
    rig.unitOfWork.run((tx) =>
      tx.putRun(aRun({ id: "turn", threadId: "w1", checkpointRef: "w1/turn" })),
    );

    await clean();

    expect(checkpoints(repo)).toEqual(["team/run-10/one/check", "w10/turn"]);
    expect(rig.store.getRun("turn")?.checkpointRef).toBeNull();
  });

  it("keeps the copies of unfinished work that the run told the owner about", async () => {
    repo.write("half done.txt", "1\n");
    const line = await keepLeftFiles(git, repo.dir, "team/run-1/one");
    await git.createCheckpoint(repo.dir, "team/run-1/one/check", "before the check");

    await clean();

    const [kept = "", ...others] = checkpoints(repo);
    expect(kept).toMatch(/^team-kept\/run-1\/one\/left-/);
    expect(others).toEqual([]);
    const commit = repo.git("rev-parse", `refs/chorus/checkpoints/${kept}`);
    expect(line).toContain(commit.slice(0, 12));
    expect(repo.git("show", `${commit}:half done.txt`)).toBe("1");
  });

  it("only warns when git fails", async () => {
    const { logger, entries } = recordingLogger();
    const missing = join(repo.dir, "missing");

    await cleanUpMergedRun({ ...rig, git, worktreesDir, logger }, run, missing);

    expect(entries.map(({ level }) => level)).toEqual(["warn", "warn"]);
  });
});

describe("finishing a run", () => {
  afterEach(async () => {
    await cleanupTeamHarnesses();
    removeTempDirs();
  });

  it.each(["merge", "keep_branch"] as const)("with %s leaves what that needs", async (action) => {
    const h = createTeamHarness({
      checkCommand: "check",
      checkRunner: {
        run: async (cwd, command) => {
          writeFileSync(join(cwd, "junk.txt"), "left by the check");
          return { command, passed: true, exitCode: 0, tail: "ok" };
        },
      },
      script: (turn) => {
        const role = turn.thread.team?.role;
        if (role === "conductor") {
          if (turn.prompt.includes("Write the summary")) return "Done.";
          const tasks = [{ ...ALPHA, topology: "best_of_n", n: 2 }];
          return fencedBlock("chorus-plan", { summary: "One", risks: [], tasks });
        }
        if (role === "judge") {
          return fencedBlock("chorus-judge", { winner: "A", reasons: "A", synthesis: "none" });
        }
        if (role === "reviewer") return fencedBlock("chorus-verdict", PASS);
        writeFileSync(join(folderOf(turn), "alpha.txt"), turn.thread.id);
        return result();
      },
    });
    const { id } = await h.service.create({
      projectId: h.project.id,
      goal: "Ship it",
      options: defaultTeamOptions({ requirePlanApproval: false, reviewersPerTask: 1 }),
    });
    await h.waitForRun(id, (run) => run.status === "awaiting_final_approval", 180_000);
    expect(checkpoints(h.repo).length).toBeGreaterThan(0);
    const before = branches(h.repo);
    const runFolder = join(h.worktreesDir, `team-${id}`);
    const left = repoAt(join(runFolder, "alpha-x.left-0ab1c2d3"));
    left.write("node_modules/tool.lock", "was in use\n");
    left.write(".uriel-removed", "");

    await h.service.finish({ runId: id, action });

    const { store } = h.rig;
    const pathOf = (threadId: string): string => store.getThread(threadId)?.worktree?.path ?? "";
    const actions = new ThreadGitActions({
      store,
      git: h.git,
      projects: { resolveCwd: (_, threadId) => (threadId ? pathOf(threadId) : h.repo.dir) },
    });
    const workers = h.createdThreads.filter(({ team }) => team?.role === "worker");
    expect(workers).toHaveLength(2);
    for (const { id: threadId } of workers) {
      expect(existsSync(pathOf(threadId))).toBe(false);
      const { files } = await actions.gitDiff({ threadId, scope: "thread" });
      expect(files.map(({ path }) => path)).toEqual(["alpha.txt"]);
    }

    const after = branches(h.repo);
    if (action === "keep_branch") {
      expect(after).toEqual(before);
      return;
    }
    expect(before).toHaveLength(4);
    expect(after).toHaveLength(2);
    const [loser = ""] = after.filter((name) => name !== "main");
    expect(h.repo.git("branch", "--no-merged", "main", "--format=%(refname:short)")).toBe(loser);
    expect(checkpoints(h.repo)).toEqual([]);
    expect(existsSync(runFolder)).toBe(false);
  });
});
