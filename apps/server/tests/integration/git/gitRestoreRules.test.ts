import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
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

function projectIgnoring(rules: string): TempRepo {
  const repo = createRepo();
  repo.write(".gitignore", rules);
  repo.write("kept.txt", "kept v1\n");
  repo.commit("project");
  return repo;
}

describe("the copy made before a restore", () => {
  it("has the files the restore deletes, also those that are ignored by now", async () => {
    const repo = projectIgnoring("*.log\n");
    repo.write("old.log", "ignored all along\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write(".gitignore", "*.log\nnotes*\nout/\n");
    repo.write("notes [1].txt", "my notes\n");
    repo.write("out/deep/result.txt", "a result\n");
    repo.write("plain.txt", "not ignored\n");

    const copy = await git.createCheckpoint(repo.dir, "copy", "before a restore", {
      beforeRestoring: "run-1",
    });
    await git.restoreCheckpoint(repo.dir, "run-1");

    for (const path of ["notes [1].txt", "out/deep/result.txt", "plain.txt"]) {
      expect(repo.exists(path)).toBe(false);
    }
    expect(repo.git("ls-tree", "-r", "--name-only", copy).trim().split("\n")).toEqual([
      ".gitignore",
      "README.md",
      "kept.txt",
      "notes [1].txt",
      "out/deep/result.txt",
      "plain.txt",
    ]);
    expect(repo.git("show", `${copy}:notes [1].txt`)).toBe("my notes");
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it.each<[string, { was: string; now: string; hide: (repo: TempRepo) => void }]>([
    [
      "a file that .gitignore hides by now",
      { was: "local.cfg", now: "local.cfg", hide: (repo) => repo.write(".gitignore", "local.*\n") },
    ],
    [
      "a file that the repository's own exclude list hides by now",
      {
        was: "local.cfg",
        now: "local.cfg",
        hide: (repo) => repo.write(".git/info/exclude", "local.*\n"),
      },
    ],
    [
      "an ignored file in a folder that stands where a file is due",
      { was: "data", now: "data/deep/x.log", hide: () => undefined },
    ],
    [
      "an ignored file that stands where a folder is due",
      {
        was: "data/in.txt",
        now: "data",
        hide: (repo) => repo.write(".git/info/exclude", "data\n"),
      },
    ],
  ])("has the newest text of %s, which the restore overwrites", async (_, { was, now, hide }) => {
    const repo = projectIgnoring("*.log\n");
    repo.write(was, "before the turn\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    if (was !== now) repo.remove(was.split("/")[0] ?? "");
    repo.write(now, "hours of work\n");
    hide(repo);

    const copy = await git.createCheckpoint(repo.dir, "copy", "before a restore", {
      beforeRestoring: "run-1",
    });
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read(was)).toBe("before the turn\n");
    expect(repo.git("show", `${copy}:${now}`)).toBe("hours of work");
  });

  it("is not made, and so nothing restored, when a repository stands where a file is due", async () => {
    const repo = projectIgnoring("*.log\n");
    repo.write("tool", "a file\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.remove("tool");
    createNestedRepo(repo, "tool");

    await expect(
      git.createCheckpoint(repo.dir, "copy", "before a restore", { beforeRestoring: "run-1" }),
    ).rejects.toThrow("The git repository in tool would be deleted with its history");
  });

  it("is not made when there is nothing to restore", async () => {
    const repo = projectIgnoring("*.log\n");
    await expect(
      git.createCheckpoint(repo.dir, "copy", "before a restore", { beforeRestoring: "gone" }),
    ).rejects.toThrow('Checkpoint "gone" was not found');
  });
});

describe("restoreCheckpoint when the run changed the ignore rules", () => {
  it("keeps a file the checkpoint ignored after the run removed its rule", async () => {
    const repo = projectIgnoring(".env\n");
    repo.write(".env", "SECRET=1\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "# nothing ignored any more\n");
    repo.write(".env", "SECRET=2\n");
    repo.write("created by agent.txt", "new\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read(".env")).toBe("SECRET=2\n");
    expect(repo.read(".gitignore")).toBe(".env\n");
    expect(repo.exists("created by agent.txt")).toBe(false);
  });

  it("removes a file the run created and then added to .gitignore", async () => {
    const repo = projectIgnoring("*.log\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("agent made.txt", "new\n");
    repo.write(".gitignore", "*.log\nagent made.txt\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("agent made.txt")).toBe(false);
    expect(repo.read(".gitignore")).toBe("*.log\n");
  });

  it("keeps ignored folders and removes new files when only an unrelated rule changed", async () => {
    const repo = projectIgnoring("node_modules/\n");
    repo.write("node_modules/pkg/index.js", "module\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "node_modules/\n*.tmp\n");
    repo.write("node_modules/pkg/index.js", "changed by agent\n");
    repo.write("node_modules/other/index.js", "new\n");
    repo.write("src/created.ts", "new\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("node_modules/pkg/index.js")).toBe("changed by agent\n");
    expect(repo.read("node_modules/other/index.js")).toBe("new\n");
    expect(repo.exists("src")).toBe(false);
    expect(repo.read(".gitignore")).toBe("node_modules/\n");
  });

  it("judges files by a .gitignore in a subfolder as the checkpoint had it", async () => {
    const repo = createRepo();
    repo.write("tools/.gitignore", "*.tmp\n");
    repo.write("tools/run.sh", "run\n");
    repo.commit("tools");
    repo.write("tools/cache.tmp", "cache\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.remove("tools/.gitignore");
    repo.write("tools/other/.gitignore", "*\n");
    repo.write("tools/other/hidden.txt", "hidden\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("tools/cache.tmp")).toBe("cache\n");
    expect(repo.read("tools/.gitignore")).toBe("*.tmp\n");
    expect(repo.exists("tools/other")).toBe(false);
  });

  it("honours a negated rule in the checkpoint's .gitignore", async () => {
    const repo = projectIgnoring("*.log\n!keep.log\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "# cleared\n");
    repo.write("keep.log", "created\n");
    repo.write("drop.log", "created\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("keep.log")).toBe(false);
    expect(repo.read("drop.log")).toBe("created\n");
  });

  it("works from a folder inside the repository and with Windows line endings in .gitignore", async () => {
    const repo = projectIgnoring(".env\r\n");
    repo.write(".env", "SECRET=1\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write(".gitignore", "\n");
    repo.write("sub/created.txt", "new\n");
    await git.restoreCheckpoint(join(repo.dir, "sub"), "run-1");

    expect(repo.read(".env")).toBe("SECRET=1\n");
    expect(repo.exists("sub")).toBe(false);
  });
});

describe("restoreCheckpoint with repositories inside the tree", () => {
  it("restores everything else when an uncommitted repository appears after the checkpoint", async () => {
    const repo = projectIgnoring("*.log\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("aaa.txt", "created\n");
    repo.write("kept.txt", "edited by agent\n");
    const scaffold = createNestedRepo(repo, "scaffold", { commit: false });
    scaffold.write("main.rs", "fn main() {}\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("aaa.txt")).toBe(false);
    expect(repo.read("kept.txt")).toBe("kept v1\n");
    expect(scaffold.read("main.rs")).toBe("fn main() {}\n");
    expect(scaffold.exists(".git")).toBe(true);
  });

  it("never deletes a repository with commits that appeared after the checkpoint", async () => {
    const repo = projectIgnoring("*.log\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("aaa.txt", "created\n");
    repo.write("kept.txt", "edited by agent\n");
    const nested = createNestedRepo(repo, "nested");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.exists("aaa.txt")).toBe(false);
    expect(repo.read("kept.txt")).toBe("kept v1\n");
    expect(nested.git("log", "--format=%s")).toBe("nested initial");
    expect(nested.read("inner.txt")).toBe("inner\n");
  });

  it("leaves a worktree placed inside the repository alone", async () => {
    const repo = projectIgnoring("*.log\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    repo.write("kept.txt", "edited by agent\n");
    repo.git("worktree", "add", "--quiet", "-b", "task", ".worktrees/task", "HEAD");
    repoAt(join(repo.dir, ".worktrees", "task")).write("work.txt", "in the worktree\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("kept.txt")).toBe("kept v1\n");
    expect(repo.read(".worktrees/task/work.txt")).toBe("in the worktree\n");
    expect(repo.git("worktree", "list", "--porcelain")).toContain("branch refs/heads/task");
  });

  it("restores the files around a submodule without moving it", async () => {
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
    await git.createCheckpoint(repo.dir, "run-1", "before");

    const submodule = repoAt(join(repo.dir, "libs/lib"));
    submodule.git("config", "user.name", "S");
    submodule.git("config", "user.email", "s@example.com");
    submodule.write("more.txt", "m\n");
    const moved = submodule.commit("move submodule");
    repo.write("README.md", "edited by agent\n");
    repo.write("created.txt", "new\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("README.md")).toBe("# readme\n");
    expect(repo.exists("created.txt")).toBe(false);
    expect(submodule.git("rev-parse", "HEAD")).toBe(moved);
  });

  it("keeps a repository that existed at the checkpoint untouched", async () => {
    const repo = projectIgnoring("*.log\n");
    const nested = createNestedRepo(repo, "vendor/lib");
    await git.createCheckpoint(repo.dir, "run-1", "before");

    nested.write("inner.txt", "edited\n");
    repo.write("kept.txt", "edited by agent\n");
    await git.restoreCheckpoint(repo.dir, "run-1");

    expect(repo.read("kept.txt")).toBe("kept v1\n");
    expect(nested.read("inner.txt")).toBe("edited\n");
  });
});
