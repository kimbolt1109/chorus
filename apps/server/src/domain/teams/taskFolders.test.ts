import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGit, WorktreeInfo } from "@/domain/git/workspaceGit.js";
import type { Logger } from "@/lib/logger.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

import { clearRunFolder, keepLeftFiles, removeTaskFolders, restoreFolder } from "./taskFolders.js";

const COPY = "0123456789abcdef0123456789abcdef01234567";

afterEach(removeTempDirs);

function rig(files: string[], copy: () => Promise<string> = async () => COPY) {
  const path = createTempDir("task folder ");
  const listed: WorktreeInfo[] = [{ path, branch: "b", head: "h" }];
  const posts: string[] = [];
  const git = {
    listWorktrees: vi.fn(async () => listed),
    uncommittedPaths: vi.fn(async () => files),
    isOnBranch: vi.fn(async () => true),
    nestedRepositories: vi.fn(async (): Promise<string[]> => []),
    lockWorktree: vi.fn(async () => undefined),
    createCheckpoint: vi.fn(copy),
    removeWorktree: vi.fn(async () => undefined),
    createWorktree: vi.fn(async () => undefined),
  };
  const logger = { warn: vi.fn() } as unknown as Logger;
  const persistence = {
    postSystem: (_runId: string, text: string) => posts.push(text) as never,
  };
  const deps = { git: git as unknown as WorkspaceGit, logger, persistence };
  return { deps, git, listed, path, posts };
}

describe("keepLeftFiles", () => {
  it("names the files and the commit that holds them", async () => {
    const { deps } = rig(["1", "2", "3", "4", "5", "6", "7"]);

    const line = await keepLeftFiles(deps.git, "C:/wt", "team/r/t");

    expect(line).toContain("1, 2, 3, 4, 5 and 2 more");
    expect(line).toContain("commit 0123456789ab");
  });

  it("copies nothing when everything is committed", async () => {
    const { deps, git } = rig([]);

    expect(await keepLeftFiles(deps.git, "C:/wt", "team/r/t")).toBeNull();
    expect(git.createCheckpoint).not.toHaveBeenCalled();
  });
});

describe("restoreFolder", () => {
  const folder = { path: "C:/wt/task", branch: "b" };
  const remade = { ...folder, baseRef: "b", existingBranch: true };

  it("makes the folder again from its branch, off git's list first when it is still on it", async () => {
    const { deps, git, listed } = rig([]);
    listed[0] = { path: folder.path, branch: "b", head: "h", missing: true };
    await restoreFolder(deps.git, "C:/repo", folder);
    expect(git.removeWorktree).toHaveBeenCalledWith("C:/repo", folder.path);
    expect(git.createWorktree).toHaveBeenCalledWith("C:/repo", remade);
  });

  it("leaves a folder that is there alone", async () => {
    const { deps, git, listed } = rig([]);
    listed[0] = { path: folder.path, branch: "b", head: "h" };
    await restoreFolder(deps.git, "C:/repo", folder);
    expect(git.removeWorktree).not.toHaveBeenCalled();
    expect(git.createWorktree).not.toHaveBeenCalled();
  });

  it("leaves it alone too when its worker switched it to another branch", async () => {
    const { deps, git, listed } = rig([]);
    listed[0] = { path: folder.path, branch: "elsewhere", head: "h" };
    await restoreFolder(deps.git, "C:/repo", folder);
    expect(git.removeWorktree).not.toHaveBeenCalled();
    expect(git.createWorktree).not.toHaveBeenCalled();
  });

  it("moves aside what is left of a folder that was removed, and says nothing", async () => {
    const { repo, git, runFolder, path, kept, onKept } = lost();
    repo.git("branch", "b");
    repoAt(path).write("node_modules/tool.lock", "in use\n");
    repoAt(path).write(".uriel-removed", "");

    await restoreFolder(git, repo.dir, { path, branch: "b" }, onKept);

    expect(repo.gitIn(path, "branch", "--show-current")).toBe("b");
    expect(existsSync(join(path, "node_modules"))).toBe(false);
    const aside = readdirSync(runFolder).filter((name) => name !== "alpha-a1");
    expect(aside).toEqual([expect.stringMatching(/^alpha-a1\.left-/)]);
    expect(existsSync(join(runFolder, aside[0]!, "node_modules", "tool.lock"))).toBe(true);
    expect(kept).toEqual([]);
  });
});

function lost() {
  const repo = createRepo();
  const git = createWorkspaceForTests();
  const runFolder = createTempDir("task folders ");
  const kept: string[] = [];
  const onKept = (where: string) => kept.push(where);
  return { repo, git, runFolder, path: join(runFolder, "alpha-a1"), kept, onKept };
}

describe("restoreFolder, when the folder lost its .git", () => {
  it.each([
    ["git still lists it", false],
    ["somebody pruned git's list", true],
  ])("makes the folder again and says where what was in it is (%s)", async (_, isPruned) => {
    const { repo, git, path, kept, onKept } = lost();
    await git.createWorktree(repo.dir, { path, branch: "b", baseRef: "main" });
    repoAt(path).write("draft.txt", "not committed\n");
    rmSync(join(path, ".git"));
    if (isPruned) repo.git("worktree", "prune");

    await restoreFolder(git, repo.dir, { path, branch: "b" }, onKept);

    expect(repo.gitIn(path, "status", "--porcelain")).toBe("");
    expect(kept).toEqual([expect.stringMatching(/alpha-a1\.kept-[0-9a-f]{8}$/)]);
    expect(repoAt(kept[0]!).read("draft.txt")).toBe("not committed\n");
  });

  it("makes it again when nothing is in it any more", async () => {
    const { repo, git, runFolder, path, kept, onKept } = lost();
    await git.createWorktree(repo.dir, { path, branch: "b", baseRef: "main" });
    for (const name of readdirSync(path)) rmSync(join(path, name));

    await restoreFolder(git, repo.dir, { path, branch: "b" }, onKept);

    expect(repo.gitIn(path, "status", "--porcelain")).toBe("");
    expect(readdirSync(runFolder)).toEqual(["alpha-a1"]);
    expect(kept).toEqual([]);
  });
});

describe("clearRunFolder", () => {
  function rigged() {
    const repo = createRepo();
    const git = createWorkspaceForTests();
    const worktreesDir = createTempDir("worktrees ");
    const posts: string[] = [];
    const logger = { warn: vi.fn() } as unknown as Logger;
    const persistence = { postSystem: (_run: string, text: string) => posts.push(text) };
    const deps = { git, worktreesDir, logger, persistence };
    const folder = join(worktreesDir, "team-run");
    return { repo, git, deps, folder, posts, clear: () => clearRunFolder(deps, "run", repo.dir) };
  }

  it("deletes what is left of removed folders, and nothing that may hold work", async () => {
    const { repo, git, folder, clear, posts } = rigged();
    const inRun = repoAt(folder);
    for (const name of ["integration", "alpha-a1.left-0ab1c2d3"]) {
      inRun.write(`${name}/node_modules/tool.lock`, "was in use\n");
      inRun.write(`${name}/.uriel-removed`, "");
    }
    inRun.write("beta-b1.kept-0ab1c2d3/draft.txt", "in no copy\n");
    inRun.write("cloned-c1/.git", "gitdir: C:/gone/.git/worktrees/cloned-c1\n");
    inRun.write("notes.txt", "the owner's\n");
    const listed = { path: join(folder, "delta-d1"), branch: "delta", baseRef: "main" };
    await git.createWorktree(repo.dir, listed);
    rmSync(join(listed.path, ".git"));

    await clear();

    expect(readdirSync(folder).sort()).toEqual([
      "beta-b1.kept-0ab1c2d3",
      "cloned-c1",
      "delta-d1",
      "notes.txt",
    ]);
    expect(posts).toEqual([expect.stringContaining(`${join(folder, "cloned-c1")} stays`)]);
  });

  it("keeps and names a folder with unsaved files that was dropped from git's list", async () => {
    const { repo, git, deps, folder, clear, posts } = rigged();
    const path = join(folder, "alpha-a1");
    await git.createWorktree(repo.dir, { path, branch: "alpha", baseRef: "main" });
    repoAt(path).write("draft.txt", "not committed\n");
    rmSync(join(path, ".git"));
    await removeTaskFolders(deps, "run", repo.dir, [path]);
    repo.git("worktree", "prune");

    await clear();

    expect(repoAt(path).read("draft.txt")).toBe("not committed\n");
    expect(posts).toEqual([
      expect.stringContaining(`${path} was not removed`),
      expect.stringContaining(`${path} stays`),
    ]);
  });
});

describe("removeTaskFolders", () => {
  it("removes a folder once its uncommitted files are in a copy, and says where", async () => {
    const { deps, git, path, posts } = rig(["a.txt"]);

    await removeTaskFolders(deps, "run", "C:/repo", [path]);

    expect(git.removeWorktree).toHaveBeenCalledWith("C:/repo", path);
    expect(posts).toEqual([expect.stringMatching(/a\.txt.*commit 0123456789ab/)]);
  });

  it("keeps a folder that cannot be copied, and says so", async () => {
    const { deps, git, path, posts } = rig(["a.txt"], async () => {
      throw new Error("disk full");
    });

    await removeTaskFolders(deps, "run", "C:/repo", [path]);

    expect(git.removeWorktree).not.toHaveBeenCalled();
    expect(posts).toEqual([expect.stringContaining(`${path} was not removed`)]);
  });

  it("leaves a folder with unsaved files alone when asked to keep them, and removes a clean one", async () => {
    const dirty = rig(["a.txt"]);
    await removeTaskFolders(dirty.deps, "run", "C:/repo", [dirty.path], "keep");
    expect(dirty.git.createCheckpoint).not.toHaveBeenCalled();
    expect(dirty.git.removeWorktree).not.toHaveBeenCalled();
    expect(dirty.posts).toEqual([expect.stringContaining(`${dirty.path} stays`)]);

    const clean = rig([]);
    await removeTaskFolders(clean.deps, "run", "C:/repo", [clean.path], "keep");
    expect(clean.git.removeWorktree).toHaveBeenCalledWith("C:/repo", clean.path);
    expect(clean.posts).toEqual([]);
  });

  it.each(["copy", "keep"] as const)(
    "keeps and locks a folder that holds a repository of its own, and says so (%s)",
    async (unsaved) => {
      const { deps, git, path, posts } = rig(["a.txt"]);
      git.nestedRepositories.mockResolvedValue(["sub/"]);

      await removeTaskFolders(deps, "run", "C:/repo", [path], unsaved);

      expect(git.removeWorktree).not.toHaveBeenCalled();
      expect(git.lockWorktree).toHaveBeenCalledWith("C:/repo", path, expect.any(String));
      expect(posts).toEqual([expect.stringContaining(`${path} stays`)]);
      expect(posts[0]).toContain("sub/");
    },
  );

  describe("a folder on no branch", () => {
    function detached(files: string[], isOnBranch: () => Promise<boolean>) {
      const made = rig(files);
      made.listed[0] = { path: made.path, branch: null, head: "h" };
      made.git.isOnBranch.mockImplementation(isOnBranch);
      return made;
    }

    it.each([
      [[], /no branch are kept in commit 0123456789ab/],
      [["a.txt"], /no branch.*not committed \(a\.txt\).*kept in commit 0123456789ab/],
    ])("goes once its commits are in a copy, and with files %j", async (files, said) => {
      const { deps, git, path, posts } = detached(files, async () => false);
      await removeTaskFolders(deps, "run", "C:/repo", [path]);
      expect(git.createCheckpoint).toHaveBeenCalledTimes(1);
      expect(git.removeWorktree).toHaveBeenCalledWith("C:/repo", path);
      expect(posts).toEqual([expect.stringMatching(said)]);
    });

    it("goes without a copy when some branch holds its commits", async () => {
      const { deps, git, path, posts } = detached([], async () => true);
      await removeTaskFolders(deps, "run", "C:/repo", [path]);
      expect(git.createCheckpoint).not.toHaveBeenCalled();
      expect(git.removeWorktree).toHaveBeenCalledWith("C:/repo", path);
      expect(posts).toEqual([]);
    });

    it("stays, and the run says so, when asked to keep what is unsaved", async () => {
      const { deps, git, path, posts } = detached([], async () => false);
      await removeTaskFolders(deps, "run", "C:/repo", [path], "keep");
      expect(git.removeWorktree).not.toHaveBeenCalled();
      expect(posts).toEqual([`Folder ${path} stays, with commits that are on no branch.`]);
    });

    it("stays, and the run says so, when git cannot say whether its commits are on one", async () => {
      const { deps, git, path, posts } = detached([], () => Promise.reject(new Error("git died")));
      await removeTaskFolders(deps, "run", "C:/repo", [path]);
      expect(git.removeWorktree).not.toHaveBeenCalled();
      expect(posts).toEqual([expect.stringMatching(/was not removed, because its commits/)]);
    });
  });

  it("leaves a locked folder and a folder that is no worktree alone", async () => {
    const { deps, git, listed, path, posts } = rig(["a.txt"]);
    listed[0] = { ...listed[0]!, locked: true };

    await removeTaskFolders(deps, "run", "C:/repo", [path, "C:/elsewhere"]);

    expect(git.uncommittedPaths).not.toHaveBeenCalled();
    expect(git.removeWorktree).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
  });
});
