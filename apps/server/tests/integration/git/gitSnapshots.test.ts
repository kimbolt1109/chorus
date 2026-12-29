import { join } from "node:path";

import { NotFoundError, ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createBareRemote,
  createNestedRepo,
  createRepo,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

function treeOf(repo: TempRepo, commit: string): string {
  return repo.git("rev-parse", `${commit}^{tree}`);
}

describe("snapshot", () => {
  it("returns the tree of the working tree, untracked files included", async () => {
    const repo = createRepo();
    repo.write("tracked edit.txt", "1");
    repo.commit("add tracked");
    repo.write("tracked edit.txt", "2");
    repo.write("untracked dir/new file.txt", "3");

    const tree = await git.snapshot(repo.dir);

    const listing = repo.git("ls-tree", "-r", "--name-only", tree).split("\n");
    expect(listing).toEqual(["README.md", "tracked edit.txt", "untracked dir/new file.txt"]);
    expect(repo.git("cat-file", "blob", `${tree}:tracked edit.txt`)).toBe("2");
  });

  it("leaves ignored files out", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "*.log\nbuild/\n");
    repo.commit("ignore");
    repo.write("debug.log", "noise");
    repo.write("build/out.js", "noise");
    const tree = await git.snapshot(repo.dir);
    expect(repo.git("ls-tree", "-r", "--name-only", tree).split("\n")).toEqual([
      ".gitignore",
      "README.md",
    ]);
  });

  it("does not touch the real index", async () => {
    const repo = createRepo();
    repo.write("staged.txt", "s");
    repo.git("add", "staged.txt");
    repo.write("unstaged.txt", "u");
    const indexBefore = repo.readBytes(".git/index");
    const stagedBefore = repo.git("diff", "--cached", "--name-only");

    await git.snapshot(repo.dir);

    expect(repo.readBytes(".git/index").equals(indexBefore)).toBe(true);
    expect(repo.git("diff", "--cached", "--name-only")).toBe(stagedBefore);
    expect(repo.git("status", "--porcelain")).toContain("?? unstaged.txt");
  });

  it("works before the first commit", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("only.txt", "1");
    const tree = await git.snapshot(repo.dir);
    expect(repo.git("ls-tree", "-r", "--name-only", tree)).toBe("only.txt");
  });

  it("captures the whole tree when called from a subfolder", async () => {
    const repo = createRepo();
    repo.write("sub/inner.txt", "1");
    repo.write("outer.txt", "2");
    const tree = await git.snapshot(join(repo.dir, "sub"));
    expect(repo.git("ls-tree", "-r", "--name-only", tree).split("\n")).toEqual([
      "README.md",
      "outer.txt",
      "sub/inner.txt",
    ]);
  });
});

describe("snapshot with repositories inside the tree", () => {
  function names(repo: TempRepo, tree: string): string[] {
    return repo.git("ls-tree", "-r", "--name-only", tree).split("\n");
  }

  it("leaves out a repository that has no commit yet instead of failing", async () => {
    const repo = createRepo();
    repo.write("keep.txt", "1");
    createNestedRepo(repo, "scaffold", { commit: false });
    repo.write("scaffold/new.txt", "2");

    const tree = await git.snapshot(repo.dir);

    expect(names(repo, tree)).toEqual(["README.md", "keep.txt"]);
  });

  it("leaves out a repository with commits and a worktree placed inside the tree", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "vendor/lib");
    repo.git("worktree", "add", "--quiet", "-b", "task", ".worktrees/task", "HEAD");

    const tree = await git.snapshot(repo.dir);

    expect(names(repo, tree)).toEqual(["README.md"]);
  });

  it("finds a repository below an untracked folder, from a subfolder", async () => {
    const repo = createRepo();
    repo.write("sub/plain.txt", "p");
    createNestedRepo(repo, "sub/deep/inner", { commit: false });

    const tree = await git.snapshot(join(repo.dir, "sub"));

    expect(names(repo, tree)).toEqual(["README.md", "sub/plain.txt"]);
  });

  it("still tracks the files of a folder that holds a repository and tracked files", async () => {
    const repo = createRepo();
    repo.write("mixed/tracked.txt", "t");
    repo.commit("mixed");
    createNestedRepo(repo, "mixed/inner", { commit: false });
    repo.write("mixed/tracked.txt", "t2");

    const tree = await git.snapshot(repo.dir);

    expect(names(repo, tree)).toEqual(["README.md", "mixed/tracked.txt"]);
    expect(repo.git("cat-file", "blob", `${tree}:mixed/tracked.txt`)).toBe("t2");
  });

  it("records a committed submodule at the commit it is on", async () => {
    const library = createRepo();
    const repo = createRepo();
    repo.git(
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "--quiet",
      library.dir,
      "libs/lib",
    );
    repo.commit("add submodule");
    const submodule = repoAt(join(repo.dir, "libs/lib"));
    submodule.git("config", "user.name", "S");
    submodule.git("config", "user.email", "s@example.com");
    submodule.write("more.txt", "m");
    const moved = submodule.commit("move submodule");

    const tree = await git.snapshot(repo.dir);

    expect(repo.git("ls-tree", tree, "libs/lib")).toContain(moved);
  });

  it("can diff and checkpoint a tree that holds an uncommitted repository", async () => {
    const repo = createRepo();
    createNestedRepo(repo, "scaffold", { commit: false });
    repo.write("work.txt", "w");

    const commit = await git.createCheckpoint(repo.dir, "run-1", "before");
    const diff = await git.diff(repo.dir, "run-1", "worktree");
    const stat = await git.diffStat(repo.dir, commit, "worktree");

    expect(diff.files).toEqual([]);
    expect(stat).toEqual({ files: 0, additions: 0, deletions: 0 });
  });
});

describe("createCheckpoint", () => {
  it("stores a commit of the working tree under refs/chorus/checkpoints", async () => {
    const repo = createRepo();
    repo.write("work.txt", "in progress");

    const commit = await git.createCheckpoint(repo.dir, "run-1", "before run 1");

    expect(repo.git("rev-parse", "refs/chorus/checkpoints/run-1")).toBe(commit);
    expect(repo.git("log", "-1", "--format=%s", commit)).toBe("before run 1");
    expect(repo.git("rev-parse", `${commit}^`)).toBe(repo.git("rev-parse", "HEAD"));
    expect(repo.git("ls-tree", "-r", "--name-only", commit).split("\n")).toContain("work.txt");
    expect(repo.git("status", "--porcelain")).toBe("?? work.txt");
  });

  it("works without a configured git identity and before the first commit", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.git("config", "--unset", "user.name");
    repo.git("config", "--unset", "user.email");
    repo.write("a.txt", "1");
    const commit = await git.createCheckpoint(repo.dir, "first", "start");
    expect(repo.git("log", "-1", "--format=%an", commit)).toBe("Chorus");
  });

  it("keeps checkpoints out of branches and away from push", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    await git.createCheckpoint(repo.dir, "run-1", "cp");

    expect(repo.git("for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");
    await git.push(repo.dir);

    const remoteRefs = repo.git("ls-remote", "origin");
    expect(remoteRefs).toContain("refs/heads/main");
    expect(remoteRefs).not.toContain("refs/chorus");
  });

  it("replaces a checkpoint stored under the same name", async () => {
    const repo = createRepo();
    const first = await git.createCheckpoint(repo.dir, "run-1", "one");
    repo.write("later.txt", "1");
    const second = await git.createCheckpoint(repo.dir, "run-1", "two");
    expect(second).not.toBe(first);
    expect(repo.git("rev-parse", "refs/chorus/checkpoints/run-1")).toBe(second);
  });

  it("rejects names git cannot store as a ref", async () => {
    const repo = createRepo();
    await expect(git.createCheckpoint(repo.dir, "bad..name", "x")).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(git.createCheckpoint(repo.dir, "", "x")).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("restoreCheckpoint", () => {
  function projectWithIgnoredFile(): TempRepo {
    const repo = createRepo();
    repo.write(".gitignore", "*.log\n");
    repo.write("kept.txt", "kept v1\n");
    repo.write("edited.txt", "edited v1\n");
    repo.write("deleted.txt", "deleted v1\n");
    repo.write("dir one/nested.txt", "nested v1\n");
    repo.commit("project");
    return repo;
  }

  it("puts the working tree back exactly as it was at the checkpoint", async () => {
    const repo = projectWithIgnoredFile();
    repo.write("edited.txt", "edited at checkpoint\n");
    repo.write("untracked at checkpoint.txt", "u\n");
    repo.write("debug.log", "ignored at checkpoint\n");
    const checkpoint = await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("edited.txt", "edited by agent\n");
    repo.remove("deleted.txt");
    repo.remove("dir one");
    repo.remove("untracked at checkpoint.txt");
    repo.write("created by agent.txt", "new\n");
    repo.write("new dir/created too.txt", "new\n");
    repo.write("debug.log", "ignored changed by agent\n");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("edited.txt")).toBe("edited at checkpoint\n");
    expect(repo.read("deleted.txt")).toBe("deleted v1\n");
    expect(repo.read("dir one/nested.txt")).toBe("nested v1\n");
    expect(repo.read("untracked at checkpoint.txt")).toBe("u\n");
    expect(repo.exists("created by agent.txt")).toBe(false);
    expect(repo.exists("new dir")).toBe(false);
    expect(repo.read("debug.log")).toBe("ignored changed by agent\n");
    expect(await git.snapshot(repo.dir)).toBe(treeOf(repo, checkpoint));
  });

  it("leaves the real index and HEAD alone", async () => {
    const repo = projectWithIgnoredFile();
    const checkpoint = await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("edited.txt", "edited by agent\n");
    repo.write("staged by user.txt", "s\n");
    repo.git("add", "staged by user.txt");
    const indexBefore = repo.readBytes(".git/index");
    const head = repo.git("rev-parse", "HEAD");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.readBytes(".git/index").equals(indexBefore)).toBe(true);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
    expect(repo.exists("staged by user.txt")).toBe(false);
    expect(await git.snapshot(repo.dir)).toBe(treeOf(repo, checkpoint));
  });

  it("restores a file where a folder has since been created, and the reverse", async () => {
    const repo = projectWithIgnoredFile();
    repo.write("flip", "was a file\n");
    repo.write("folder/inside.txt", "was inside\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.remove("flip");
    repo.write("flip/now inside.txt", "x\n");
    repo.remove("folder");
    repo.write("folder", "now a file\n");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("flip")).toBe("was a file\n");
    expect(repo.read("folder/inside.txt")).toBe("was inside\n");
  });

  it("keeps a folder that still holds ignored files", async () => {
    const repo = projectWithIgnoredFile();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("scratch/made.txt", "new\n");
    repo.write("scratch/keep.log", "ignored\n");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("scratch/made.txt")).toBe(false);
    expect(repo.read("scratch/keep.log")).toBe("ignored\n");
  });

  it("restores from a subfolder as if called at the root", async () => {
    const repo = projectWithIgnoredFile();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("edited.txt", "changed\n");
    repo.write("top level new.txt", "n\n");

    await git.restoreCheckpoint(join(repo.dir, "dir one"), "run-1");

    expect(repo.read("edited.txt")).toBe("edited v1\n");
    expect(repo.exists("top level new.txt")).toBe(false);
  });

  it("restores a repository that had no commit when the checkpoint was taken", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("early.txt", "early\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("early.txt", "late\n");
    repo.write("late.txt", "late\n");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("early.txt")).toBe("early\n");
    expect(repo.exists("late.txt")).toBe(false);
  });

  it("does nothing when the working tree already matches", async () => {
    const repo = projectWithIgnoredFile();
    await git.createCheckpoint(repo.dir, "run-1", "before");
    await expect(git.restoreCheckpoint(repo.dir, "run-1")).resolves.toEqual({
      left: [],
      unlinked: [],
    });
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("brings back the original line endings when autocrlf converts them", async () => {
    const repo = createRepo();
    repo.git("config", "core.autocrlf", "true");
    repo.write("crlf.txt", "line one\r\nline two\r\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("crlf.txt", "changed\r\n");

    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("crlf.txt")).toBe("line one\r\nline two\r\n");
  });

  it("throws NotFoundError for a checkpoint that does not exist", async () => {
    const repo = createRepo();
    await expect(git.restoreCheckpoint(repo.dir, "nope")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("restores nested checkpoint names", async () => {
    const repo = createRepo();
    repo.write("a.txt", "v1\n");
    await git.createCheckpoint(repo.dir, "thread-1/run-2", "before");
    repo.write("a.txt", "v2\n");
    await git.restoreCheckpoint(repo.dir, "thread-1/run-2");
    expect(repo.read("a.txt")).toBe("v1\n");
  });
});

describe("deleteCheckpoints", () => {
  it("deletes one checkpoint by its name, not others whose names only begin the same", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "run-1", "a");
    await git.createCheckpoint(repo.dir, "run-10", "b");

    expect(await git.deleteCheckpoints(repo.dir, "run-1")).toEqual(["run-1"]);
    expect(await git.deleteCheckpoints(repo.dir, "")).toEqual([]);

    expect(repo.git("for-each-ref", "--format=%(refname)", "refs/chorus")).toBe(
      "refs/chorus/checkpoints/run-10",
    );
  });

  it("deletes the checkpoints below a name and says which they were", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "run-1/before", "a");
    await git.createCheckpoint(repo.dir, "run-1/after", "b");
    await git.createCheckpoint(repo.dir, "run-2/before", "c");

    expect(await git.deleteCheckpoints(repo.dir, "run-1/")).toEqual([
      "run-1/after",
      "run-1/before",
    ]);

    expect(repo.git("for-each-ref", "--format=%(refname)", "refs/chorus")).toBe(
      "refs/chorus/checkpoints/run-2/before",
    );
  });

  it("returns no names when nothing matches", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "run-1", "a");
    expect(await git.deleteCheckpoints(repo.dir, "other")).toEqual([]);
    expect(await git.deleteCheckpoints(createRepo().dir, "run")).toEqual([]);
  });
});
