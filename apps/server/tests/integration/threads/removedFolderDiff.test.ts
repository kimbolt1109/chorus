import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { RpcParams } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { aRun, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { createRepo, removeTempDirs, repoAt, type TempRepo } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

const BRANCH = "chorus/task/alpha-1";

describe("the changes of a thread whose folder was removed", () => {
  let repo: TempRepo;
  let rig: ThreadTestRig;
  let base: string;
  let work: string;

  /** Two turns in a worktree, each committed, and then the folder is gone. */
  beforeEach(async () => {
    repo = createRepo();
    rig = createThreadTestRig();
    const project = await rig.projects.addProject({ path: repo.dir });
    base = repo.git("rev-parse", "HEAD");
    const path = join(rig.worktreesDir, "alpha");
    repo.git("worktree", "add", "--quiet", "-b", BRANCH, path, base);
    const folder = repoAt(path);
    await rig.git.createCheckpoint(path, "t1/r1", "before turn 1");
    folder.write("alpha.txt", "one\n");
    folder.commit("alpha");
    await rig.git.createCheckpoint(path, "t1/r2", "before turn 2");
    folder.write("beta.txt", "two\n");
    folder.commit("beta");
    work = folder.git("rev-parse", "HEAD");
    repo.git("worktree", "remove", "--force", path);
    repo.write("other.txt", "somebody else's\n");
    repo.commit("other work on main");

    const worktree = { path, branch: BRANCH, baseRef: base };
    const team = { runId: "team-1", taskId: "task-1", role: "worker" as const };
    rig.unitOfWork.run((tx) => {
      tx.putTeamRun(aTeamRun({ projectId: project.id }));
      tx.putThread(aThread({ id: "t1", projectId: project.id, worktree, team }));
      tx.putRun(aRun({ id: "r1", threadId: "t1", ordinal: 1, checkpointRef: "t1/r1" }));
      tx.putRun(aRun({ id: "r2", threadId: "t1", ordinal: 2, checkpointRef: "t1/r2" }));
    });
  });

  afterEach(async () => {
    await rig.close();
    removeTempDirs();
  });

  async function files(params: Omit<RpcParams<"git.diff">, "threadId">): Promise<string[]> {
    const diff = await rig.threads.gitDiff({ threadId: "t1", ...params });
    return diff.files.map(({ path }) => path);
  }

  /** What "Merge into main" leaves: the work in main, without its branch and checkpoints. */
  function merge(): void {
    repo.git("merge", "--quiet", "--no-ff", "-m", "merge alpha", BRANCH);
    repo.git("branch", "--quiet", "-D", BRANCH);
    rig.unitOfWork.run((tx) => {
      for (const id of ["r1", "r2"]) {
        const run = tx.getRun(id);
        if (run !== null) tx.putRun({ ...run, checkpointRef: null });
      }
    });
  }

  it("are read from its branch", async () => {
    expect(await files({ scope: "thread" })).toEqual(["alpha.txt", "beta.txt"]);
    expect(await files({ scope: "changes" })).toEqual(["alpha.txt", "beta.txt"]);
    expect(await files({ scope: "run", runId: "r1" })).toEqual(["alpha.txt"]);
    expect(await files({ scope: "run" })).toEqual(["beta.txt"]);
    expect(await files({ scope: "commit", commitSha: work })).toEqual(["beta.txt"]);
    expect(await files({ scope: "uncommitted" })).toEqual([]);
  });

  it("are read from the commit its team run merged, once the branch is gone too", async () => {
    merge();
    rig.unitOfWork.run((tx) => tx.putTeamTask(aTeamTask({ branch: BRANCH, reviewedCommit: work })));

    expect(await files({ scope: "thread" })).toEqual(["alpha.txt", "beta.txt"]);
    await expect(files({ scope: "run" })).rejects.toThrow(/no copy .* before this turn/);
  });

  it("are said to be gone when nothing holds them any more, not to be none", async () => {
    merge();
    const another = { branch: "chorus/task/alpha-2", reviewedCommit: work };
    rig.unitOfWork.run((tx) => tx.putTeamTask(aTeamTask(another)));

    for (const scope of ["thread", "changes", "run"] as const) {
      await expect(files({ scope })).rejects.toThrow(/folder .* removed.*chorus\/task\/alpha-1/);
    }
  });

  it("are still none for a project without git", async () => {
    const path = join(rig.worktreesDir, "plain");
    mkdirSync(path);
    const plain = await rig.projects.addProject({ path });
    rig.unitOfWork.run((tx) => tx.putThread(aThread({ id: "t2", projectId: plain.id })));
    expect(await rig.threads.gitDiff({ threadId: "t2", scope: "thread" })).toEqual({
      baseRef: null,
      files: [],
    });
  });
});
