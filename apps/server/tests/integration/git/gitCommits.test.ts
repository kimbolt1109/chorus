import { chmodSync } from "node:fs";
import { join } from "node:path";

import { ConflictError, ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GitError } from "@/infrastructure/git-core/gitError.js";

import {
  createBareRemote,
  createNestedRepo,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

/** A repository where `feature` and `main` both edit clash.txt differently; checked out on main. */
function divergedRepo(): TempRepo {
  const repo = createRepo();
  repo.write("clash.txt", "base\n");
  repo.commit("base");
  repo.git("switch", "--quiet", "--create", "feature");
  repo.write("clash.txt", "feature side\n");
  repo.write("feature only.txt", "f\n");
  repo.commit("feature work");
  repo.git("switch", "--quiet", "main");
  repo.write("clash.txt", "main side\n");
  repo.commit("main work");
  return repo;
}

describe("commitAll", () => {
  it("stages modified, deleted and untracked files and commits them", async () => {
    const repo = createRepo();
    repo.write("edited.txt", "1\n");
    repo.write("deleted.txt", "1\n");
    repo.commit("base");
    repo.write("edited.txt", "2\n");
    repo.remove("deleted.txt");
    repo.write("new dir/created.txt", "n\n");

    const commit = await git.commitAll(repo.dir, "agent work\n\nmore detail");

    expect(commit).toBe(repo.git("rev-parse", "HEAD"));
    expect(repo.git("log", "-1", "--format=%B")).toBe("agent work\n\nmore detail");
    expect(repo.git("status", "--porcelain")).toBe("");
    expect(repo.git("show", "--name-status", "--format=", "HEAD").split("\n").sort()).toEqual([
      "A\tnew dir/created.txt",
      "D\tdeleted.txt",
      "M\tedited.txt",
    ]);
  });

  it("makes the first commit of an empty repository", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("first.txt", "1\n");
    const commit = await git.commitAll(repo.dir, "first");
    expect(commit).toBe(repo.git("rev-parse", "HEAD"));
  });

  it("leaves out a nested repository that has no commit yet, as the diff does", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "newcrate", { commit: false });
    repo.write("a.txt", "a\n");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");
    const commit = await git.commitAll(repo.dir, "agent work");

    expect(diff.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(repo.git("show", "--name-only", "--format=", commit)).toBe("a.txt");
  });

  it("does not record a nested repository with commits as a gitlink", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "vendor/lib");
    repo.write("a.txt", "a\n");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");
    const commit = await git.commitAll(repo.dir, "agent work");

    expect(diff.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(repo.git("ls-tree", "-r", "--name-only", commit).split("\n")).toEqual([
      "README.md",
      "a.txt",
    ]);
    expect(repo.git("status", "--porcelain")).toBe("?? vendor/");
  });

  it("throws ConflictError when only a nested repository is new", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "newcrate", { commit: false });
    const head = repo.git("rev-parse", "HEAD");

    await expect(git.commitAll(repo.dir, "empty")).rejects.toBeInstanceOf(ConflictError);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
  });

  it("throws ConflictError when there is nothing to commit", async () => {
    const repo = createRepo();
    const head = repo.git("rev-parse", "HEAD");
    await expect(git.commitAll(repo.dir, "empty")).rejects.toBeInstanceOf(ConflictError);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
  });

  it("treats a commit message that starts with a dash as a message", async () => {
    const repo = createRepo();
    repo.write("a.txt", "1\n");
    await git.commitAll(repo.dir, "--amend is just text");
    expect(repo.git("log", "-1", "--format=%s")).toBe("--amend is just text");
  });

  it("surfaces git's message when the commit fails", async () => {
    const repo = createRepo();
    repo.write("a.txt", "1\n");
    repo.git("config", "--unset", "user.name");
    repo.git("config", "--unset", "user.email");
    const failure = await git.commitAll(repo.dir, "x").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).stderr).toContain("Please tell me who you are");
  });
});

describe("merge", () => {
  it("merges with a merge commit even when a fast-forward was possible", async () => {
    const repo = createRepo();
    repo.git("switch", "--quiet", "--create", "feature");
    repo.write("feature.txt", "f\n");
    repo.commit("feature");
    repo.git("switch", "--quiet", "main");

    const result = await git.merge(repo.dir, "feature", "Merge feature");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.commit).toBe(repo.git("rev-parse", "HEAD"));
    expect(repo.git("log", "-1", "--format=%s")).toBe("Merge feature");
    expect(repo.git("rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3);
    expect(repo.read("feature.txt")).toBe("f\n");
  });

  it("merges diverged branches that touch different files", async () => {
    const repo = createRepo();
    repo.git("switch", "--quiet", "--create", "feature");
    repo.write("feature.txt", "f\n");
    repo.commit("feature");
    repo.git("switch", "--quiet", "main");
    repo.write("main.txt", "m\n");
    repo.commit("main");

    expect((await git.merge(repo.dir, "feature", "Merge feature")).ok).toBe(true);
    expect(repo.exists("feature.txt") && repo.exists("main.txt")).toBe(true);
  });

  it("lists the conflicting files and leaves the merge in progress", async () => {
    const repo = divergedRepo();

    const result = await git.merge(repo.dir, "feature", "Merge feature");

    expect(result).toEqual({ ok: false, conflicts: ["clash.txt"] });
    expect(repo.exists(".git/MERGE_HEAD")).toBe(true);
    expect(repo.read("clash.txt")).toContain("<<<<<<<");
    expect(repo.read("feature only.txt")).toBe("f\n");
  });

  it("restores the branch exactly when the merge is aborted", async () => {
    const repo = divergedRepo();
    const head = repo.git("rev-parse", "HEAD");
    await git.merge(repo.dir, "feature", "Merge feature");

    await git.abortMerge(repo.dir);

    expect(repo.exists(".git/MERGE_HEAD")).toBe(false);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
    expect(repo.git("status", "--porcelain")).toBe("");
    expect(repo.read("clash.txt")).toBe("main side\n");
    expect(repo.exists("feature only.txt")).toBe(false);
  });

  it("concludes a resolved merge with commitAll", async () => {
    const repo = divergedRepo();
    await git.merge(repo.dir, "feature", "Merge feature");
    repo.write("clash.txt", "resolved\n");

    const commit = await git.commitAll(repo.dir, "Merge feature, resolved");

    expect(repo.exists(".git/MERGE_HEAD")).toBe(false);
    expect(repo.git("rev-list", "--parents", "-n", "1", commit).split(" ")).toHaveLength(3);
    expect(repo.read("clash.txt")).toBe("resolved\n");
  });

  it("does not take the conflicts of someone else's merge for its own", async () => {
    const repo = divergedRepo();
    repo.git("branch", "other", "main~1");
    expect(() => repo.git("merge", "feature")).toThrow();
    const status = repo.git("status", "--porcelain");
    const merging = repo.git("rev-parse", "MERGE_HEAD");

    await expect(git.merge(repo.dir, "other", "Merge other")).rejects.toBeInstanceOf(GitError);

    expect(repo.git("rev-parse", "MERGE_HEAD")).toBe(merging);
    expect(repo.git("status", "--porcelain")).toBe(status);
  });

  it("leaves nothing half done when a hook refuses the merge commit", async () => {
    const repo = createRepo();
    repo.git("switch", "--quiet", "--create", "feature");
    repo.write("feature.txt", "f\n");
    repo.commit("feature");
    repo.git("switch", "--quiet", "main");
    repo.write(".git/hooks/pre-merge-commit", "#!/bin/sh\necho not today >&2\nexit 1\n");
    chmodSync(join(repo.dir, ".git/hooks/pre-merge-commit"), 0o755);

    const failure = await git.merge(repo.dir, "feature", "x").catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).stderr).toContain("not today");
    expect(repo.exists(".git/MERGE_HEAD")).toBe(false);
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("reports git's message when the branch does not exist", async () => {
    const repo = createRepo();
    await expect(git.merge(repo.dir, "no-such-branch", "x")).rejects.toBeInstanceOf(GitError);
  });

  it("refuses a branch name that looks like an option", async () => {
    const repo = createRepo();
    await expect(git.merge(repo.dir, "--abort", "x")).rejects.toBeInstanceOf(ValidationError);
  });

  it("is already up to date when the branch was merged before", async () => {
    const repo = createRepo();
    repo.git("branch", "same");
    const result = await git.merge(repo.dir, "same", "Merge same");
    expect(result).toEqual({ ok: true, commit: repo.git("rev-parse", "HEAD") });
  });
});

describe("mergeBase", () => {
  it("is where two branches parted, and null when one is gone or no name at all", async () => {
    const repo = createRepo();
    const base = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "-q", "-b", "feature");
    repo.git("commit", "-q", "--allow-empty", "-m", "on feature");
    repo.git("checkout", "-q", "-");
    repo.git("commit", "-q", "--allow-empty", "-m", "next");

    expect(await git.mergeBase(repo.dir, "feature", "HEAD")).toBe(base);
    expect(await git.mergeBase(repo.dir, "gone", "HEAD")).toBeNull();
    expect(await git.mergeBase(repo.dir, "--all", "HEAD")).toBeNull();
  });
});

describe("isAncestor", () => {
  it("answers for commits, branches and checkpoints, and no for what is not there", async () => {
    const repo = divergedRepo();
    await git.createCheckpoint(repo.dir, "team/r/t/check", "before");

    expect(await git.isAncestor(repo.dir, "main~1", "feature")).toBe(true);
    expect(await git.isAncestor(repo.dir, "main", "main")).toBe(true);
    expect(await git.isAncestor(repo.dir, "main", "feature")).toBe(false);
    expect(await git.isAncestor(repo.dir, "HEAD", "team/r/t/check")).toBe(true);
    expect(await git.isAncestor(repo.dir, "HEAD", "team/r/other/check")).toBe(false);
    expect(await git.isAncestor(repo.dir, "gone", "main")).toBe(false);

    repo.write("next.txt", "n\n");
    repo.commit("moved on");
    expect(await git.isAncestor(repo.dir, "HEAD", "team/r/t/check")).toBe(false);
  });
});

describe("isOnBranch", () => {
  it("is false for a commit made on a detached HEAD until a branch or a tag holds it", async () => {
    const repo = createRepo();
    const git = createWorkspaceForTests();
    repo.git("switch", "--quiet", "--detach");
    expect(await git.isOnBranch(repo.dir)).toBe(true);

    repo.write("tried.txt", "tried\n");
    repo.commit("tried");
    await git.createCheckpoint(repo.dir, "team/r/t", "a checkpoint is no branch");
    expect(await git.isOnBranch(repo.dir)).toBe(false);

    repo.git("tag", "kept");
    expect(await git.isOnBranch(repo.dir)).toBe(true);
    repo.git("tag", "--delete", "kept");
    repo.git("branch", "kept");
    expect(await git.isOnBranch(repo.dir)).toBe(true);
  });
});

describe("commitsIn", () => {
  it("names those of the commits and branches that are in another, and none that is not there", async () => {
    const repo = divergedRepo();
    const base = repo.git("rev-parse", "main~1");
    const gone = "0123456789012345678901234567890123456789";
    const asked = ["main", "feature", base, "no-such-branch", gone, "feature~1"];

    expect(await git.commitsIn(repo.dir, asked, "HEAD")).toEqual(["main", base, "feature~1"]);
    expect(await git.commitsIn(repo.dir, asked, "feature")).toEqual(["feature", base, "feature~1"]);
    expect(await git.commitsIn(repo.dir, asked, "no-such-branch")).toEqual([]);
    expect(await git.commitsIn(repo.dir, [], "HEAD")).toEqual([]);
  });
});

describe("uncommittedPaths", () => {
  it("lists edited, staged, deleted, renamed and new files, and nothing for a clean tree", async () => {
    const repo = createRepo();
    for (const name of ["edited", "staged", "deleted", "old"])
      repo.write(`${name}.txt`, `${name}\n`);
    repo.write(".gitignore", "ignored.txt\n");
    repo.commit("five files");
    expect(await git.uncommittedPaths(repo.dir)).toEqual([]);

    repo.write("edited.txt", "changed\n");
    repo.write("staged.txt", "changed\n");
    repo.git("add", "staged.txt");
    repo.git("rm", "--quiet", "deleted.txt");
    repo.git("mv", "old.txt", "renamed.txt");
    repo.write("dir/new.txt", "new\n");
    repo.write("ignored.txt", "x\n");

    expect((await git.uncommittedPaths(repo.dir)).sort()).toEqual([
      "deleted.txt",
      "dir/new.txt",
      "edited.txt",
      "renamed.txt",
      "staged.txt",
    ]);
  });

  it("leaves a nested repository out, as a commit of everything does", async () => {
    const repo = createRepo();
    repo.write("nested/inside.txt", "x\n");
    repo.git("init", "--quiet", "nested");

    expect(await git.uncommittedPaths(repo.dir)).toEqual([]);
  });
});

describe("nestedRepositories", () => {
  it("lists the folders whose history no commit of this repository holds", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "new", { commit: false });
    createNestedRepo(repo, "deep/tool");
    createNestedRepo(repo, "ignored");
    repo.write(".gitignore", "ignored/\n");
    repo.write("plain/file.txt", "1\n");

    expect((await git.nestedRepositories(repo.dir)).sort()).toEqual(["deep/tool/", "new/"]);
  });

  it("lists one that somebody committed, which is only a link to it", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "linked");
    repo.commit("adds the folder");
    expect(await git.uncommittedPaths(repo.dir)).toEqual([]);

    expect(await git.nestedRepositories(repo.dir)).toEqual(["linked"]);
  });

  it("does not list a submodule at rest, but does once something in it changed", async () => {
    const library = createRepo();
    const repo = createRepo();
    repo.git("-c", "protocol.file.allow=always", "submodule", "add", "--quiet", library.dir, "lib");
    repo.commit("adds a submodule");
    expect(await git.nestedRepositories(repo.dir)).toEqual([]);

    repo.write("lib/README.md", "# edited\n");

    expect(await git.nestedRepositories(repo.dir)).toEqual(["lib"]);
  });
});

describe("unfinishedOperation", () => {
  it.each([
    { operation: "merge", begin: (repo: TempRepo) => repo.git("merge", "feature") },
    { operation: "rebase", begin: (repo: TempRepo) => repo.git("rebase", "feature") },
    { operation: "cherry-pick", begin: (repo: TempRepo) => repo.git("cherry-pick", "feature") },
    { operation: "revert", begin: (repo: TempRepo) => repo.git("revert", "main~1") },
  ])("names a $operation that stopped on a conflict", async ({ operation, begin }) => {
    const repo = divergedRepo();
    expect(() => begin(repo)).toThrow();

    expect(await git.unfinishedOperation(repo.dir)).toBe(operation);
  });

  it("still names a merge whose conflicts are all resolved", async () => {
    const repo = divergedRepo();
    expect(() => repo.git("merge", "feature")).toThrow();
    repo.write("clash.txt", "resolved\n");
    repo.git("add", "clash.txt");

    expect(await git.unfinishedOperation(repo.dir)).toBe("merge");
  });

  it.each(["cherry-pick", "revert"])(
    "still names a %s of several commits after one conflict was committed",
    async (command) => {
      const repo = createRepo();
      repo.write("clash.txt", "base\n");
      repo.commit("base");
      repo.git("switch", "--quiet", "--create", "side");
      repo.write("clash.txt", "side\n");
      const clashing = repo.commit("clashes");
      repo.write("more.txt", "1\n");
      const second = repo.commit("second");
      repo.write("more.txt", "2\n");
      const third = repo.commit("third");
      if (command === "cherry-pick") repo.git("switch", "--quiet", "main");
      repo.write("clash.txt", "in the way\n");
      repo.commit("in the way");
      const picks = [clashing, second, third];
      expect(() => repo.git(command, "--no-edit", ...picks)).toThrow();
      repo.write("clash.txt", "resolved\n");
      repo.commit("resolved by hand");
      expect(repo.git("status")).toMatch(/currently in progress/);

      expect(await git.unfinishedOperation(repo.dir)).toBe("cherry-pick or revert");

      repo.git(command, "--quit");
      expect(await git.unfinishedOperation(repo.dir)).toBeNull();
    },
  );

  it("names a bisect, and the conflicts a stash left with no operation behind them", async () => {
    const bisecting = divergedRepo();
    bisecting.git("bisect", "start");
    expect(await git.unfinishedOperation(bisecting.dir)).toBe("bisect");

    const stashed = createRepo();
    stashed.write("a.txt", "base\n");
    stashed.commit("base");
    stashed.write("a.txt", "stashed\n");
    stashed.git("stash");
    stashed.write("a.txt", "committed\n");
    stashed.commit("moved on");
    expect(() => stashed.git("stash", "pop")).toThrow();
    expect(await git.unfinishedOperation(stashed.dir)).toBe("conflict");
  });

  it("is null in a project at rest, whatever a worktree of it is doing", async () => {
    const repo = divergedRepo();
    const path = join(createTempDir("chorus worktrees "), "task");
    await git.createWorktree(repo.dir, { path, branch: "task", baseRef: "main" });
    repo.write("edited.txt", "not committed\n");
    expect((await git.merge(path, "feature", "Merge feature")).ok).toBe(false);

    expect(await git.unfinishedOperation(repo.dir)).toBeNull();
    expect(await git.unfinishedOperation(path)).toBe("merge");
  });
});

describe("resetWorktreeClean", () => {
  it("puts the folder back on a branch and the branch on a commit, also when the branch is gone", async () => {
    const repo = createRepo();
    const start = repo.git("rev-parse", "HEAD");
    for (const leave of [
      () => repo.git("switch", "--quiet", "--create", "other"),
      () => repo.git("branch", "--move", "renamed"),
    ]) {
      leave();
      repo.write("made.txt", "made\n");
      repo.commit("made elsewhere");
      repo.write("left.txt", "left\n");

      await git.resetWorktreeClean!(repo.dir, { branch: "main", commit: start });

      expect(repo.git("symbolic-ref", "HEAD")).toBe("refs/heads/main");
      expect(repo.git("rev-parse", "main")).toBe(start);
      expect(repo.git("status", "--porcelain")).toBe("");
    }
    expect(repo.git("ls-tree", "--name-only", "renamed")).toContain("made.txt");
  });
});

describe("branches", () => {
  it("lists local branches and the current one", async () => {
    const repo = createRepo();
    repo.git("branch", "chorus/task/a-1");
    repo.git("branch", "develop");

    expect(await git.branches(repo.dir)).toEqual({
      current: "main",
      branches: ["chorus/task/a-1", "develop", "main"],
    });
  });

  it("has no current branch on a detached HEAD", async () => {
    const repo = createRepo();
    repo.git("checkout", "--quiet", "--detach");
    expect((await git.branches(repo.dir)).current).toBeNull();
  });

  it("names the branch of a repository with no commit", async () => {
    const repo = createRepo({ initialCommit: false });
    expect(await git.branches(repo.dir)).toEqual({ current: "main", branches: [] });
  });
});

describe("push", () => {
  it("pushes to origin and sets the upstream on the first push", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("switch", "--quiet", "--create", "chorus/task/push-1");
    repo.write("pushed.txt", "p\n");
    const commit = repo.commit("to push");

    await git.push(repo.dir);

    expect(repo.git("rev-parse", "--abbrev-ref", "chorus/task/push-1@{upstream}")).toBe(
      "origin/chorus/task/push-1",
    );
    expect(repo.git("ls-remote", "origin", "refs/heads/chorus/task/push-1")).toContain(commit);
  });

  it("pushes new commits on later calls", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    await git.push(repo.dir);
    repo.write("more.txt", "m\n");
    const second = repo.commit("second");

    await git.push(repo.dir);

    expect(repo.git("ls-remote", "origin", "refs/heads/main")).toContain(second);
  });

  it("pushes only the current branch even when push.default is matching", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("config", "push.default", "matching");
    await git.push(repo.dir);
    repo.git("switch", "--quiet", "--create", "other");
    repo.git("push", "--quiet", "origin", "other");
    const otherOnRemote = repo.git("ls-remote", "origin", "refs/heads/other");
    repo.write("other.txt", "o\n");
    repo.commit("other moves on");
    repo.git("switch", "--quiet", "main");
    repo.write("main.txt", "m\n");
    const mainCommit = repo.commit("main moves on");

    await git.push(repo.dir);

    expect(repo.git("ls-remote", "origin", "refs/heads/main")).toContain(mainCommit);
    expect(repo.git("ls-remote", "origin", "refs/heads/other")).toBe(otherOnRemote);
  });

  it("pushes a task branch made from origin/main to origin/<branch> and leaves origin/main alone", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("push", "--quiet", "origin", "main");
    const mainOnRemote = repo.git("ls-remote", "origin", "refs/heads/main");
    const path = join(createTempDir("chorus worktrees "), "task");
    const branch = "chorus/task/pushed-1";
    await git.createWorktree(repo.dir, { path, branch, baseRef: "origin/main" });
    const task = repoAt(path);
    expect(() => task.git("config", "--get", `branch.${branch}.remote`)).toThrow();
    expect(() => task.git("config", "--get", `branch.${branch}.merge`)).toThrow();
    task.write("agent.txt", "a\n");
    const first = task.commit("agent work");

    await git.push(path);

    expect(task.git("ls-remote", "origin", `refs/heads/${branch}`)).toContain(first);
    expect(task.git("ls-remote", "origin", "refs/heads/main")).toBe(mainOnRemote);
    expect(task.git("rev-parse", "--abbrev-ref", `${branch}@{upstream}`)).toBe(`origin/${branch}`);

    task.write("more.txt", "m\n");
    const second = task.commit("more agent work");
    await git.push(path);

    expect(task.git("ls-remote", "origin", `refs/heads/${branch}`)).toContain(second);
    expect(task.git("ls-remote", "origin", "refs/heads/main")).toBe(mainOnRemote);
  });

  it("pushes a branch switched off origin/main to origin/<branch> and leaves origin/main alone", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("push", "--quiet", "origin", "main");
    const mainOnRemote = repo.git("ls-remote", "origin", "refs/heads/main");
    repo.git("switch", "--quiet", "-c", "feat", "origin/main");
    expect(repo.git("rev-parse", "--abbrev-ref", "feat@{upstream}")).toBe("origin/main");
    repo.write("feat.txt", "f\n");
    const commit = repo.commit("feature work");

    await git.push(repo.dir);

    expect(repo.git("ls-remote", "origin", "refs/heads/feat")).toContain(commit);
    expect(repo.git("ls-remote", "origin", "refs/heads/main")).toBe(mainOnRemote);
    expect(repo.git("rev-parse", "--abbrev-ref", "feat@{upstream}")).toBe("origin/feat");
  });

  it("pushes HEAD:refs/heads/<branch> even when a tag shares the branch name", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("switch", "--quiet", "--create", "release");
    repo.git("tag", "release");
    repo.write("rel.txt", "r\n");
    const commit = repo.commit("release work");

    await git.push(repo.dir);

    expect(repo.git("ls-remote", "origin", "refs/heads/release")).toContain(commit);
    expect(repo.git("config", "--get", "branch.release.remote")).toBe("origin");
    expect(repo.git("config", "--get", "branch.release.merge")).toBe("refs/heads/release");
  });

  it("pushes to the same-named branch of a remote other than origin when that is the upstream", async () => {
    const fork = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", createBareRemote());
    repo.git("remote", "add", "fork", fork);
    repo.git("push", "--quiet", "--set-upstream", "fork", "main");
    repo.write("more.txt", "m\n");
    const second = repo.commit("second");

    await git.push(repo.dir);

    expect(repo.git("ls-remote", "fork", "refs/heads/main")).toContain(second);
    expect(repo.git("ls-remote", "origin", "refs/heads/main")).toBe("");
  });

  it("sets origin as the upstream when the branch only tracks a local branch", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("branch", "--quiet", "--track", "follower", "main");
    repo.git("switch", "--quiet", "follower");

    await git.push(repo.dir);

    expect(repo.git("rev-parse", "--abbrev-ref", "follower@{upstream}")).toBe("origin/follower");
  });

  it("refuses to push a detached HEAD", async () => {
    const repo = createRepo();
    repo.git("checkout", "--quiet", "--detach");
    await expect(git.push(repo.dir)).rejects.toBeInstanceOf(ConflictError);
  });

  it("fails with git's message when there is no origin", async () => {
    const repo = createRepo();
    await expect(git.push(repo.dir)).rejects.toBeInstanceOf(GitError);
  });
});
