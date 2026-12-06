import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createBareRemote,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 30_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

describe("isRepository and repositoryRoot", () => {
  it("recognises a repository and a folder inside it", async () => {
    const repo = createRepo();
    mkdirSync(join(repo.dir, "src", "deep"), { recursive: true });
    expect(await git.isRepository(repo.dir)).toBe(true);
    expect(await git.isRepository(join(repo.dir, "src", "deep"))).toBe(true);
  });

  it("says no for a plain folder and for a folder that does not exist", async () => {
    const plain = createTempDir();
    expect(await git.isRepository(plain)).toBe(false);
    expect(await git.isRepository(join(plain, "missing"))).toBe(false);
  });

  it("returns the top of the repository from a nested folder", async () => {
    const repo = createRepo();
    mkdirSync(join(repo.dir, "src", "deep"), { recursive: true });
    expect(await git.repositoryRoot(join(repo.dir, "src", "deep"))).toBe(repo.dir);
  });
});

describe("headCommit", () => {
  it("is null before the first commit", async () => {
    const repo = createRepo({ initialCommit: false });
    expect(await git.headCommit(repo.dir)).toBeNull();
  });

  it("is the id of the latest commit", async () => {
    const repo = createRepo();
    expect(await git.headCommit(repo.dir)).toBe(repo.git("rev-parse", "HEAD"));
  });
});

describe("status", () => {
  it("reports a clean repository on its branch", async () => {
    const repo = createRepo();
    expect(await git.status(repo.dir)).toEqual({
      isRepo: true,
      branch: "main",
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
      canOpenPullRequest: false,
    });
  });

  it("reports every kind of file state", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("unstaged edit.txt", "one\n");
    repo.write("staged edit.txt", "one\n");
    repo.write("unstaged delete.txt", "one\n");
    repo.write("staged delete.txt", "one\n");
    repo.write("to rename.txt", "a\nb\nc\nd\ne\nf\ng\nh\n");
    repo.commit("base");

    repo.write("unstaged edit.txt", "two\n");
    repo.write("staged edit.txt", "two\n");
    repo.git("add", "staged edit.txt");
    repo.remove("unstaged delete.txt");
    repo.git("rm", "--quiet", "staged delete.txt");
    repo.git("mv", "to rename.txt", "renamed file.txt");
    repo.write("new staged.txt", "x\n");
    repo.git("add", "new staged.txt");
    repo.write("dir with space/untracked.txt", "x\n");

    const { files } = await git.status(repo.dir);
    const byPath = new Map(files.map((file) => [file.path, file]));
    expect(byPath.get("unstaged edit.txt")).toEqual({
      path: "unstaged edit.txt",
      status: "modified",
      staged: false,
    });
    expect(byPath.get("staged edit.txt")).toMatchObject({ status: "modified", staged: true });
    expect(byPath.get("unstaged delete.txt")).toMatchObject({ status: "deleted", staged: false });
    expect(byPath.get("staged delete.txt")).toMatchObject({ status: "deleted", staged: true });
    expect(byPath.get("renamed file.txt")).toMatchObject({ status: "renamed", staged: true });
    expect(byPath.get("new staged.txt")).toMatchObject({ status: "added", staged: true });
    expect(byPath.get("dir with space/untracked.txt")).toMatchObject({
      status: "untracked",
      staged: false,
    });
    expect(files).toHaveLength(7);
  });

  it("lists untracked files one by one, not as folders", async () => {
    const repo = createRepo();
    repo.write("a/one.txt", "1");
    repo.write("a/two.txt", "2");
    const paths = (await git.status(repo.dir)).files.map((file) => file.path).sort();
    expect(paths).toEqual(["a/one.txt", "a/two.txt"]);
  });

  it("reports unmerged files as conflicted", async () => {
    const repo = createRepo();
    repo.write("clash.txt", "base\n");
    repo.commit("base");
    repo.git("switch", "--quiet", "--create", "other");
    repo.write("clash.txt", "other\n");
    repo.commit("other");
    repo.git("switch", "--quiet", "main");
    repo.write("clash.txt", "main\n");
    repo.commit("main");
    expect(() => repo.git("merge", "other")).toThrow();

    const { files } = await git.status(repo.dir);
    expect(files).toEqual([{ path: "clash.txt", status: "conflicted", staged: false }]);
  });

  it("reports upstream, ahead and behind", async () => {
    const remote = createBareRemote();
    const repo = createRepo();
    repo.git("remote", "add", "origin", remote);
    repo.git("push", "--quiet", "--set-upstream", "origin", "main");
    repo.write("local.txt", "1");
    repo.commit("local one");
    repo.write("local2.txt", "2");
    repo.commit("local two");

    const other = createRepo({ initialCommit: false });
    other.git("remote", "add", "origin", remote);
    other.git("fetch", "--quiet", "origin");
    other.git("checkout", "--quiet", "-b", "main", "origin/main");
    other.write("remote.txt", "r");
    other.commit("remote one");
    other.git("push", "--quiet", "origin", "main");
    repo.git("fetch", "--quiet", "origin");

    const status = await git.status(repo.dir);
    expect(status).toMatchObject({ upstream: "origin/main", ahead: 2, behind: 1 });
  });

  it("reports no branch on a detached HEAD", async () => {
    const repo = createRepo();
    repo.git("checkout", "--quiet", "--detach");
    expect((await git.status(repo.dir)).branch).toBeNull();
  });

  it("works before the first commit", async () => {
    const repo = createRepo({ initialCommit: false });
    repo.write("first.txt", "1");
    const status = await git.status(repo.dir);
    expect(status).toMatchObject({ isRepo: true, branch: "main" });
    expect(status.files).toEqual([{ path: "first.txt", status: "untracked", staged: false }]);
  });

  it("reports a folder that is not a repository without failing", async () => {
    expect(await git.status(createTempDir())).toEqual({
      isRepo: false,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
      canOpenPullRequest: false,
    });
  });

  it("still answers while another git process holds the index lock", async () => {
    const repo = createRepo();
    repo.write("touch.txt", "1");
    repo.write(".git/index.lock", "");
    const status = await git.status(repo.dir);
    expect(status.files).toEqual([{ path: "touch.txt", status: "untracked", staged: false }]);
    expect(repo.exists(".git/index.lock")).toBe(true);
  });
});
