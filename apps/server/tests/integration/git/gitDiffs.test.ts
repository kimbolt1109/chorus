import { NotFoundError, ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createGitWorkspace } from "@/infrastructure/git/gitWorkspace.js";

import {
  createNestedRepo,
  createRepo,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

afterEach(removeTempDirs);

function numbered(count: number, label = "line"): string {
  return Array.from({ length: count }, (_, index) => `${label} ${index + 1}\n`).join("");
}

describe("diff", () => {
  it("shows a modified file with its counts and unified patch", async () => {
    const repo = createRepo();
    repo.write("notes.txt", "one\ntwo\nthree\n");
    repo.commit("notes");
    repo.write("notes.txt", "one\nTWO\nthree\nfour\n");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.baseRef).toBe("HEAD");
    expect(diff.files).toHaveLength(1);
    const [file] = diff.files;
    expect(file).toMatchObject({
      path: "notes.txt",
      kind: "modify",
      additions: 2,
      deletions: 1,
      binary: false,
      truncated: false,
    });
    expect(file?.patch).toContain("diff --git a/notes.txt b/notes.txt");
    expect(file?.patch).toContain("-two\n+TWO\n three\n+four\n");
  });

  it("includes untracked files as additions", async () => {
    const repo = createRepo();
    repo.write("new dir/fresh file.txt", "a\nb\nc\n");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({
      path: "new dir/fresh file.txt",
      kind: "add",
      additions: 3,
      deletions: 0,
    });
    expect(diff.files[0]?.patch).toContain("new file mode");
    expect(diff.files[0]?.patch).toContain("+a\n+b\n+c\n");
    expect(repo.git("diff", "--cached", "--name-only")).toBe("");
  });

  it("does not list ignored files", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "*.log\n");
    repo.commit("ignore");
    repo.write("noise.log", "x\n");
    expect((await git.diff(repo.dir, "HEAD", "worktree")).files).toEqual([]);
  });

  it("shows a deleted file", async () => {
    const repo = createRepo();
    repo.write("doomed.txt", "a\nb\n");
    repo.commit("doomed");
    repo.remove("doomed.txt");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files).toEqual([
      expect.objectContaining({ path: "doomed.txt", kind: "delete", additions: 0, deletions: 2 }),
    ]);
  });

  it("marks a binary file, with no patch and zero counts", async () => {
    const repo = createRepo();
    repo.write("logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255]));

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files).toEqual([
      {
        path: "logo.png",
        kind: "add",
        additions: 0,
        deletions: 0,
        patch: "",
        binary: true,
        truncated: false,
      },
    ]);
  });

  it("reports a rename with the old path", async () => {
    const repo = createRepo();
    repo.write("old name.txt", numbered(20));
    repo.commit("old");
    repo.remove("old name.txt");
    repo.write("new name.txt", `${numbered(20)}one more\n`);

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({
      path: "new name.txt",
      oldPath: "old name.txt",
      kind: "rename",
      additions: 1,
      deletions: 0,
    });
    expect(diff.files[0]?.patch).toContain("rename from old name.txt");
  });

  it("handles file names with spaces and non-ASCII characters", async () => {
    const repo = createRepo();
    repo.write("caf\u00e9 menu/cr\u00e8me br\u00fbl\u00e9e.txt", "yum\n");

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files.map((file) => file.path)).toEqual([
      "caf\u00e9 menu/cr\u00e8me br\u00fbl\u00e9e.txt",
    ]);
    expect(diff.files[0]?.patch).toContain("+yum\n");
  });

  it("keeps several files in order, each with its own patch", async () => {
    const repo = createRepo();
    repo.write("a.txt", "a\n");
    repo.write("b.txt", "b\n");
    repo.write("c.txt", "c\n");
    const diff = await git.diff(repo.dir, "HEAD", "worktree");
    expect(diff.files.map((file) => file.path)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(diff.files.map((file) => file.patch.includes(`+${file.path[0]}\n`))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("compares from a checkpoint to the working tree, by name or by full ref", async () => {
    const repo = createRepo();
    repo.write("before.txt", "1\n");
    await git.createCheckpoint(repo.dir, "run-1", "before");
    repo.write("during.txt", "2\n");

    const byName = await git.diff(repo.dir, "run-1", "worktree");
    const byRef = await git.diff(repo.dir, "refs/chorus/checkpoints/run-1", "worktree");

    expect(byName.files.map((file) => file.path)).toEqual(["during.txt"]);
    expect(byRef.files.map((file) => file.path)).toEqual(["during.txt"]);
    expect(byName.baseRef).toBe("run-1");
  });

  it("compares two checkpoints and two commits", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "start", "start");
    repo.write("middle.txt", "m\n");
    await git.createCheckpoint(repo.dir, "end", "end");
    const first = repo.git("rev-parse", "HEAD");
    repo.write("second.txt", "s\n");
    const second = repo.commit("second");

    const checkpoints = await git.diff(repo.dir, "start", "end");
    const commits = await git.diff(repo.dir, first, second);
    const relative = await git.diff(repo.dir, "HEAD~1", "HEAD");

    expect(checkpoints.files.map((file) => file.path)).toEqual(["middle.txt"]);
    expect(commits.files.map((file) => file.path)).toEqual(["middle.txt", "second.txt"]);
    expect(relative.files.map((file) => file.path)).toEqual(["middle.txt", "second.txt"]);
  });

  it("accepts a tree id from snapshot()", async () => {
    const repo = createRepo();
    const tree = await git.snapshot(repo.dir);
    repo.write("later.txt", "l\n");
    const diff = await git.diff(repo.dir, tree, "worktree");
    expect(diff.files.map((file) => file.path)).toEqual(["later.txt"]);
  });

  it("diffs a repository with no commit against the empty tree", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("first.txt", "1\n");
    const diff = await git.diff(repo.dir, EMPTY_TREE, "worktree");
    expect(diff.files).toEqual([expect.objectContaining({ path: "first.txt", kind: "add" })]);
  });

  it("returns no files when nothing changed", async () => {
    const repo = createRepo();
    expect(await git.diff(repo.dir, "HEAD", "worktree")).toEqual({ baseRef: "HEAD", files: [] });
  });

  it("cuts a long patch at maxFileBytes but still counts every line", async () => {
    const repo = createRepo();
    repo.write("big.txt", numbered(2000));

    const diff = await git.diff(repo.dir, "HEAD", "worktree", { maxFileBytes: 1000 });

    const [file] = diff.files;
    expect(file?.truncated).toBe(true);
    expect(file?.additions).toBe(2000);
    expect(Buffer.byteLength(file?.patch ?? "")).toBeLessThanOrEqual(1000);
    expect(file?.patch).toContain("diff --git a/big.txt b/big.txt");
    expect(file?.patch.endsWith("\n")).toBe(true);
  });

  it("drops the patches that no longer fit under maxTotalBytes", async () => {
    const repo = createRepo();
    repo.write("a.txt", numbered(50));
    repo.write("b.txt", numbered(50));
    repo.write("c.txt", numbered(50));

    const diff = await git.diff(repo.dir, "HEAD", "worktree", { maxTotalBytes: 800 });

    const used = diff.files.reduce((sum, file) => sum + Buffer.byteLength(file.patch), 0);
    expect(used).toBeLessThanOrEqual(800);
    expect(diff.files.map((file) => file.truncated)).toEqual([false, true, true]);
    expect(diff.files.map((file) => file.additions)).toEqual([50, 50, 50]);
    expect(diff.files[2]?.patch).toBe("");
  });

  it("leaves small patches whole under the default limits", async () => {
    const repo = createRepo();
    repo.write("small.txt", numbered(100));
    const diff = await git.diff(repo.dir, "HEAD", "worktree");
    expect(diff.files[0]?.truncated).toBe(false);
  });

  it("throws NotFoundError for an unknown revision", async () => {
    const repo = createRepo();
    await expect(git.diff(repo.dir, "no-such-ref", "worktree")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("rejects a revision that could be read as an option", async () => {
    const repo = createRepo();
    await expect(git.diff(repo.dir, "--output=evil.txt", "worktree")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(repo.exists("evil.txt")).toBe(false);
  });
});

/** A workspace whose git runs with `diff.submodule` set, as a user's own configuration would. */
function workspaceWithSubmoduleFormat(format: string) {
  return createGitWorkspace({
    env: {
      ...hermeticEnv(),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "diff.submodule",
      GIT_CONFIG_VALUE_0: format,
    },
    gitPath: gitPathForTests(),
  });
}

/** a.txt is edited, and the gitlink lib has moved to a newer commit of its own repository. */
function repoWithMovedGitlink(): TempRepo {
  const repo = createRepo();
  repo.write("a.txt", "one\n");
  const lib = createNestedRepo(repo, "lib");
  repo.git("update-index", "--add", "--cacheinfo", `160000,${lib.git("rev-parse", "HEAD")},lib`);
  repo.commit("record lib");
  lib.write("inner.txt", "inner, changed\n");
  lib.commit("nested change");
  repo.write("a.txt", "one\ntwo\n");
  return repo;
}

describe("diff of a changed gitlink", () => {
  it("lists the gitlink next to the other files", async () => {
    const repo = repoWithMovedGitlink();

    const diff = await git.diff(repo.dir, "HEAD", "worktree");

    expect(diff.files.map((file) => [file.path, file.kind])).toEqual([
      ["a.txt", "modify"],
      ["lib", "modify"],
    ]);
    expect(diff.files[1]?.patch).toContain("-Subproject commit ");
  });

  it.each(["log", "diff"])(
    "gives the same files when the user configures diff.submodule=%s",
    async (format) => {
      const repo = repoWithMovedGitlink();
      const configured = workspaceWithSubmoduleFormat(format);

      const diff = await configured.diff(repo.dir, "HEAD", "worktree");

      expect(diff).toEqual(await git.diff(repo.dir, "HEAD", "worktree"));
      expect(diff.files.map((file) => file.path)).toEqual(["a.txt", "lib"]);
    },
  );
});

describe("diffStat", () => {
  it("sums files, additions and deletions, counting binary files without lines", async () => {
    const repo = createRepo();
    repo.write("text.txt", "a\nb\nc\n");
    repo.commit("text");
    repo.write("text.txt", "a\nB\nc\nd\n");
    repo.write("new.txt", "1\n2\n");
    repo.write("blob.bin", Buffer.from([0, 1, 2, 3, 0]));

    expect(await git.diffStat(repo.dir, "HEAD", "worktree")).toEqual({
      files: 3,
      additions: 4,
      deletions: 1,
    });
  });

  it("is zero when nothing changed", async () => {
    const repo = createRepo();
    expect(await git.diffStat(repo.dir, "HEAD", "worktree")).toEqual({
      files: 0,
      additions: 0,
      deletions: 0,
    });
  });

  it("compares checkpoints", async () => {
    const repo = createRepo();
    await git.createCheckpoint(repo.dir, "a", "a");
    repo.write("x.txt", "1\n2\n3\n");
    await git.createCheckpoint(repo.dir, "b", "b");
    expect(await git.diffStat(repo.dir, "a", "b")).toEqual({
      files: 1,
      additions: 3,
      deletions: 0,
    });
  });
});
