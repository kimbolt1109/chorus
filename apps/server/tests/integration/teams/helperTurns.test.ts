import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { HelperTurns, type HelperTurnsDeps } from "@/domain/teams/helperTurns.js";
import { worktreePathKey } from "@/domain/threads/threadWorkspace.js";
import { aTeamRun } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 200_000 });

afterEach(() => {
  removeTempDirs();
});

const BRANCH = "chorus/team-1";

/** A project with Uriel's own worktree of the integration branch beside it. */
async function project(overrides: Partial<HelperTurnsDeps> = {}) {
  const repo = createRepo();
  repo.write("kept.txt", "one\n");
  repo.commit("start");
  const git = createWorkspaceForTests();
  const folder = join(createTempDir(), "integration");
  await git.createWorktree(repo.dir, { path: folder, branch: BRANCH, baseRef: "HEAD" });
  const notices: string[] = [];
  const turns = new HelperTurns({
    git,
    isOwnFolder: (_runId, path) => worktreePathKey(path) === worktreePathKey(folder),
    ensureFolder: async () => folder,
    onNotice: (_runId, text) => notices.push(text),
    ...overrides,
  });
  const run = aTeamRun({ integrationBranch: BRANCH });
  return { repo, git, folder, turns, run, notices };
}

describe("a helper turn that is not kept", () => {
  it("is undone on the integration branch, though the folder was left on another", async () => {
    const { repo, git, folder, turns, run, notices } = await project();
    const from = await turns.begin(run.id, folder);
    repo.gitIn(folder, "checkout", "--quiet", "-b", "elsewhere");
    repo.gitIn(folder, "rm", "--quiet", "kept.txt");
    repo.gitIn(folder, "commit", "--quiet", "-m", "its own");

    await turns.discard(run, repo.dir);

    expect(repo.gitIn(folder, "branch", "--show-current")).toBe(BRANCH);
    expect(await git.headCommit(folder)).toBe(from);
    expect(existsSync(join(folder, "kept.txt"))).toBe(true);
    // The branch the helper made is its own business.
    expect(repo.git("log", "--format=%s", "-1", "elsewhere")).toBe("its own");
    expect(notices).toHaveLength(1);
  });

  it("leaves a folder that is not Uriel's own alone, and says so", async () => {
    const owners = createRepo();
    owners.write("work.txt", "the owner's\n");
    owners.commit("start");
    const { repo, turns, run } = await project({
      isOwnFolder: () => false,
      ensureFolder: async () => owners.dir,
    });
    await turns.begin(run.id, owners.dir);
    owners.write("work.txt", "not yet committed\n");

    await expect(turns.discard(run, repo.dir)).rejects.toThrow(/does not reset/);

    expect(owners.git("status", "--porcelain")).toBe("M work.txt");
  });

  it("is nothing to do when the change was kept", async () => {
    const { repo, git, folder, turns, run, notices } = await project();
    await turns.begin(run.id, folder);
    repo.gitIn(folder, "commit", "--quiet", "--allow-empty", "-m", "examined");
    const head = await git.headCommit(folder);
    turns.keep(run.id);

    await turns.discard(run, repo.dir);

    expect(await git.headCommit(folder)).toBe(head);
    expect(notices).toEqual([]);
  });
});
