import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { ConflictError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "@/lib/logger.js";
import { aTeamRun } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";
import {
  createNestedRepo,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

import { IntegrationFolder } from "./integrationFolder.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(removeTempDirs);

const BRANCH = "chorus/team/run-1";

function project() {
  const repo = createRepo();
  const worktreesDir = createTempDir("chorus wt ");
  const git = createWorkspaceForTests();
  const logger = { warn: vi.fn() } as unknown as Logger;
  const helper = { atWork: false };
  const notices: string[] = [];
  const baseRef = repo.git("rev-parse", "HEAD");
  const run = aTeamRun({ id: "run-1", baseRef, integrationBranch: BRANCH });
  const folder = new IntegrationFolder({
    git,
    folderSettings: folderSettingsFor(git, run),
    worktreesDir,
    logger,
    isTurnUnderWay: () => helper.atWork,
    onNotice: (_runId, text) => notices.push(text),
  });
  const branchIn = (path: string) => repo.gitIn(path, "branch", "--show-current");
  return { repo, worktreesDir, git, folder, run, branchIn, helper, notices };
}

describe("the integration folder of a run", () => {
  it("is made once on the run's branch, however many ask at once", async () => {
    const { repo, folder, run, branchIn } = project();

    const [first, second] = await Promise.all([
      folder.ensure(run, repo.dir),
      folder.ensure(run, repo.dir),
    ]);

    expect(first).toBe(folder.defaultPath("run-1"));
    expect(second).toBe(first);
    expect(await folder.ensure(run, repo.dir)).toBe(first);
    expect(await folder.existing(run, repo.dir)).toBe(first);
    expect(branchIn(first)).toBe(BRANCH);
  });

  it("is never a folder of the owner's that has the run's branch checked out", async () => {
    const { repo, folder, run, branchIn } = project();
    const owners = join(createTempDir("owner "), "look");
    repo.git("worktree", "add", "--quiet", "-b", BRANCH, owners);

    expect(await folder.existing(run, repo.dir)).toBeNull();
    await folder.remove(run, repo.dir);
    await expect(folder.assertBranchFree(run, repo.dir)).rejects.toThrow(ConflictError);
    await expect(folder.ensure(run, repo.dir)).rejects.toThrow(`is checked out in ${owners}`);
    expect(branchIn(owners)).toBe(BRANCH);

    repo.gitIn(owners, "switch", "--quiet", "--detach");
    await expect(folder.assertBranchFree(run, repo.dir)).resolves.toBeUndefined();
    expect(await folder.ensure(run, repo.dir)).toBe(folder.defaultPath("run-1"));
  });

  it("is made beside what git could not delete of the last one, and is found there", async () => {
    const { repo, folder, run, branchIn } = project();
    const left = repoAt(folder.defaultPath("run-1"));
    left.write("node_modules/tool.lock", "in use\n");

    const path = await folder.ensure(run, repo.dir);

    expect(path).not.toBe(left.dir);
    expect(branchIn(path)).toBe(BRANCH);
    expect(await folder.existing(run, repo.dir)).toBe(path);
    expect(await folder.ensure(run, repo.dir)).toBe(path);
    await folder.remove(run, repo.dir);
    expect(existsSync(path)).toBe(false);
    expect(left.exists("node_modules/tool.lock")).toBe(true);
  });

  it("is made again from its branch when somebody deleted it", async () => {
    const { repo, folder, run } = project();
    const path = await folder.ensure(run, repo.dir);
    repoAt(path).write("merged.txt", "merged\n");
    const tip = repoAt(path).commit("a task");
    rmSync(path, { recursive: true, force: true });

    expect(await folder.existing(run, repo.dir)).toBeNull();
    expect(await folder.ensure(run, repo.dir)).toBe(path);

    expect(repo.gitIn(path, "rev-parse", "HEAD")).toBe(tip);
  });

  it("is made again without agent settings that are in no commit, and whoever asks meanwhile gets that one", async () => {
    const { repo, folder, run, branchIn, notices } = project();
    repo.git("config", "core.excludesFile", join(repo.dir, ".git/ignored"));
    repo.write(".git/ignored", ".claude\n");
    const path = await folder.ensure(run, repo.dir);
    expect(await folder.withoutLeftSettings(run, repo.dir, path, false)).toBeNull();
    repoAt(path).write(".claude/settings.local.json", "{}\n");

    const remaking = folder.withoutLeftSettings(run, repo.dir, path, false);
    await vi.waitFor(() => expect(existsSync(join(path, ".claude"))).toBe(false), 20_000);
    const asked = await folder.ensure(run, repo.dir);

    expect(asked).toBe(await remaking);
    expect(branchIn(asked)).toBe(BRANCH);
    expect(existsSync(join(asked, "README.md"))).toBe(true);
    expect(notices).toEqual([expect.stringContaining("(.claude/settings.local.json)")]);
  });

  it("is made again when only its .git is gone, and what was in it stays beside", async () => {
    const { repo, worktreesDir, folder, run, branchIn, notices } = project();
    const path = await folder.ensure(run, repo.dir);
    repoAt(path).write("draft.txt", "not committed\n");
    rmSync(join(path, ".git"));

    expect(await folder.ensure(run, repo.dir)).toBe(path);

    expect(branchIn(path)).toBe(BRANCH);
    const runFolder = join(worktreesDir, "team-run-1");
    const [kept] = readdirSync(runFolder).filter((name) => name !== "integration");
    expect(repoAt(join(runFolder, kept!)).read("draft.txt")).toBe("not committed\n");
    expect(notices).toEqual([expect.stringContaining(kept!)]);
  });

  it("is made again when nothing is in it any more", async () => {
    const { repo, folder, run, branchIn, notices } = project();
    const path = await folder.ensure(run, repo.dir);
    for (const name of readdirSync(path)) rmSync(join(path, name));

    expect(await folder.ensure(run, repo.dir)).toBe(path);

    expect(branchIn(path)).toBe(BRANCH);
    expect(notices).toEqual([]);
  });

  it("is made although the owner deleted a folder that had its branch", async () => {
    const { repo, folder, run, branchIn } = project();
    const owners = join(createTempDir("owner "), "look");
    repo.git("worktree", "add", "--quiet", "-b", BRANCH, owners);
    rmSync(owners, { recursive: true, force: true });

    expect(branchIn(await folder.ensure(run, repo.dir))).toBe(BRANCH);
  });

  it("is put back on the run's branch, but not while a helper is at work in it", async () => {
    const { repo, folder, run, branchIn, helper, notices } = project();
    const path = await folder.ensure(run, repo.dir);
    repo.gitIn(path, "switch", "--quiet", "--create", "for-a-while");
    repoAt(path).write("half.txt", "half\n");

    helper.atWork = true;
    expect(await folder.ensure(run, repo.dir)).toBe(path);
    expect(branchIn(path)).toBe("for-a-while");
    expect(existsSync(join(path, "half.txt"))).toBe(true);

    helper.atWork = false;
    expect(await folder.ensure(run, repo.dir)).toBe(path);
    expect(branchIn(path)).toBe(BRANCH);
    const copy = /commit ([0-9a-f]{12})/.exec(notices.join())![1]!;
    expect(repo.git("show", `${copy}:half.txt`)).toBe("half");
  });

  it("is removed once a copy holds what was never committed in it, and says where", async () => {
    const { repo, folder, run, notices } = project();
    const path = await folder.ensure(run, repo.dir);
    repoAt(path).write("README.md", "# the owner's try\n");
    repoAt(path).write("notes/new.txt", "not committed\n");

    await folder.remove(run, repo.dir);

    expect(existsSync(path)).toBe(false);
    expect(notices).toEqual([expect.stringContaining("notes/new.txt")]);
    const copy = /commit ([0-9a-f]{12})/.exec(notices.join())![1]!;
    expect(repo.git("show", `${copy}:notes/new.txt`)).toBe("not committed");
    expect(repo.git("show", `${copy}:README.md`)).toBe("# the owner's try");
  });

  it("is removed without a word when everything in it is committed", async () => {
    const { repo, folder, run, notices } = project();
    const path = await folder.ensure(run, repo.dir);

    await folder.remove(run, repo.dir);

    expect(existsSync(path)).toBe(false);
    expect(notices).toEqual([]);
  });

  it("stays, and says so, when it holds a repository of its own", async () => {
    const { repo, folder, run, notices } = project();
    const path = await folder.ensure(run, repo.dir);
    createNestedRepo(repoAt(path), "vendor/tool");

    await folder.remove(run, repo.dir);
    await folder.remove(run, repo.dir);

    expect(existsSync(join(path, "vendor", "tool", "inner.txt"))).toBe(true);
    expect(notices).toEqual([expect.stringContaining(`${path} stays`)]);
  });

  it("is told apart from a task's folder and from another run's", () => {
    const { folder, worktreesDir } = project();
    const inRun = (name: string) => join(worktreesDir, "team-run-1", name);

    expect(folder.isOwn("run-1", inRun("integration"))).toBe(true);
    expect(folder.isOwn("run-1", inRun("integration.0ab1c2d3"))).toBe(true);
    // The folder of a task whose id is "integration".
    expect(folder.isOwn("run-1", inRun("integration-a1-0ab1c2d3"))).toBe(false);
    expect(folder.isOwn("run-2", inRun("integration"))).toBe(false);
  });
});
