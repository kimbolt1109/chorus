import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";

import {
  createBareRemote,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

describe("worktrees", () => {
  it("creates a worktree on a new branch from the base ref, in a path with a space", async () => {
    const repo = createRepo();
    repo.write("base.txt", "base\n");
    const base = repo.commit("base");
    repo.write("later.txt", "later\n");
    repo.commit("later");
    const path = join(createTempDir("chorus worktrees "), "task one");

    await git.createWorktree(repo.dir, { path, branch: "chorus/task/one-1", baseRef: base });

    expect(existsSync(join(path, "base.txt"))).toBe(true);
    expect(existsSync(join(path, "later.txt"))).toBe(false);
    expect(repo.gitIn(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("chorus/task/one-1");
    expect(repo.gitIn(path, "rev-parse", "HEAD")).toBe(base);
  });

  it("does not track the base ref when created from a remote branch", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("push", "--quiet", "origin", "main");
    const path = join(createTempDir("chorus worktrees "), "from-remote");

    await git.createWorktree(repo.dir, {
      path,
      branch: "chorus/task/untracked-1",
      baseRef: "origin/main",
    });

    expect(() =>
      repo.gitIn(path, "config", "--get", "branch.chorus/task/untracked-1.remote"),
    ).toThrow();
    expect(() =>
      repo.gitIn(path, "config", "--get", "branch.chorus/task/untracked-1.merge"),
    ).toThrow();
  });

  it("lists the main worktree and every added one with branch and head", async () => {
    const repo = createRepo();
    const head = repo.git("rev-parse", "HEAD");
    const parent = createTempDir("chorus worktrees ");
    await git.createWorktree(repo.dir, {
      path: join(parent, "a"),
      branch: "chorus/task/a-1",
      baseRef: "HEAD",
    });
    await git.createWorktree(repo.dir, {
      path: join(parent, "b b"),
      branch: "chorus/task/b-1",
      baseRef: "main",
    });

    const worktrees = await git.listWorktrees(repo.dir);

    expect(worktrees).toEqual([
      { path: repo.dir, branch: "main", head },
      { path: join(parent, "a"), branch: "chorus/task/a-1", head },
      { path: join(parent, "b b"), branch: "chorus/task/b-1", head },
    ]);
  });

  it("removes a worktree even with uncommitted and untracked changes, and forgets it", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "dirty");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/dirty-1", baseRef: "HEAD" });
    repo.write("README.md", "# changed in main\n");
    const inside = repoAt(path);
    inside.write("README.md", "# changed\n");
    inside.write("untracked.txt", "x\n");

    await git.removeWorktree(repo.dir, path);

    expect(existsSync(path)).toBe(false);
    expect((await git.listWorktrees(repo.dir)).map((worktree) => worktree.path)).toEqual([
      repo.dir,
    ]);
    expect(repo.git("branch", "--list", "chorus/task/dirty-1")).toContain("chorus/task/dirty-1");
  });

  it("refuses to remove a locked worktree, so its uncommitted files stay", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "held one");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/held-1", baseRef: "HEAD" });
    repoAt(path).write("draft.txt", "not committed\n");

    await git.lockWorktree(repo.dir, path, "holds uncommitted work");

    await expect(git.removeWorktree(repo.dir, path)).rejects.toBeInstanceOf(GitError);
    expect(existsSync(join(path, "draft.txt"))).toBe(true);
  });

  it("removes a clean worktree without force, ignored files included", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "cache/\n");
    repo.commit("ignore");
    const path = join(createTempDir("chorus worktrees "), "clean");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/clean", baseRef: "main" });
    repoAt(path).write("cache/file.txt", "1\n");
    repoAt(path).write("new.txt", "1\n");

    await expect(git.removeCleanWorktree(repo.dir, path)).rejects.toThrow(GitError);
    expect(existsSync(join(path, "cache/file.txt"))).toBe(true);

    rmSync(join(path, "new.txt"));
    await git.removeCleanWorktree(repo.dir, path);
    expect(existsSync(path)).toBe(false);
    expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
  });

  it("finishes the removal of a clean worktree that a closing program still holds open", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "held");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/held", baseRef: "main" });
    const holder = spawn(
      process.execPath,
      ["-e", "console.log(1); setTimeout(() => process.exit(), 4000)"],
      { cwd: path },
    );
    await once(holder.stdout, "data");

    await git.removeCleanWorktree(repo.dir, path);

    expect(existsSync(path)).toBe(false);
    expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
  });

  it("prunes a worktree whose folder was already deleted by hand", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "vanished");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/gone-1", baseRef: "HEAD" });
    rmSync(path, { recursive: true, force: true });

    await git.removeWorktree(repo.dir, path);

    expect((await git.listWorktrees(repo.dir)).map((worktree) => worktree.path)).toEqual([
      repo.dir,
    ]);
  });

  it("does not fail when asked to remove a path that is not a worktree", async () => {
    const repo = createRepo();
    const stranger = createTempDir("chorus stranger ");
    await expect(git.removeWorktree(repo.dir, stranger)).resolves.toBeUndefined();
    expect(existsSync(stranger)).toBe(true);
  });

  it("shares checkpoints and status between a worktree and its repository", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "shared");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/shared-1", baseRef: "HEAD" });
    repoAt(path).write("in-worktree.txt", "w\n");

    await git.createCheckpoint(path, "run-1", "in worktree");

    expect(repo.git("rev-parse", "--verify", "refs/chorus/checkpoints/run-1")).toMatch(
      /^[0-9a-f]+$/,
    );
    expect((await git.status(path)).branch).toBe("chorus/task/shared-1");
    expect(await git.repositoryRoot(path)).toBe(path);
  });

  it("rejects an invalid branch name and a base ref that looks like an option", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "invalid");
    await expect(
      git.createWorktree(repo.dir, { path, branch: "bad..branch", baseRef: "HEAD" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      git.createWorktree(repo.dir, { path, branch: "ok-branch", baseRef: "--detach" }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(existsSync(path)).toBe(false);
  });

  it("fails with git's message when the branch already exists", async () => {
    const repo = createRepo();
    repo.git("branch", "taken");
    const path = join(createTempDir("chorus worktrees "), "taken");
    const failure = await git
      .createWorktree(repo.dir, { path, branch: "taken", baseRef: "HEAD" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).stderr).toContain("already exists");
  });

  it("fails when the base ref does not exist", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "nobase");
    await expect(
      git.createWorktree(repo.dir, { path, branch: "fresh", baseRef: "no-such-commit" }),
    ).rejects.toBeInstanceOf(GitError);
  });
});
