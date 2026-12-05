import { afterEach, describe, expect, it, vi } from "vitest";

import { createGitWorkspace } from "@/infrastructure/git/gitWorkspace.js";

import {
  createBareRemote,
  createRepo,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(removeTempDirs);

describe("canOpenPullRequest", () => {
  it("is false for a repository without a remote", async () => {
    const repo = createRepo();
    expect(await createWorkspaceForTests().canOpenPullRequest(repo.dir)).toBe(false);
  });

  it("is false when origin is a local repository, and status says so too", async () => {
    const repo = createRepo();
    repo.git("remote", "add", "origin", createBareRemote());
    const git = createWorkspaceForTests();
    expect(await git.canOpenPullRequest(repo.dir)).toBe(false);
    expect((await git.status(repo.dir)).canOpenPullRequest).toBe(false);
  });

  it("is false for a GitHub origin when gh is not installed", async () => {
    const repo = createRepo();
    repo.git("remote", "add", "origin", "https://github.com/acme/widgets.git");
    const git = createGitWorkspace({
      env: { ...hermeticEnv(), PATH: "" },
      gitPath: gitPathForTests(),
    });
    expect(await git.canOpenPullRequest(repo.dir)).toBe(false);
    expect((await git.status(repo.dir)).canOpenPullRequest).toBe(false);
  });

  it("is false for a GitHub origin when gh cannot be run", async () => {
    const repo = createRepo();
    repo.git("remote", "add", "origin", "git@github.com:acme/widgets.git");
    const git = createGitWorkspace({
      env: hermeticEnv(),
      gitPath: gitPathForTests(),
      ghPath: `${repo.dir}/no-such-gh.exe`,
    });
    expect(await git.canOpenPullRequest(repo.dir)).toBe(false);
  });
});

describe("openPullRequest", () => {
  it("fails with a GitError when gh is not installed", async () => {
    const repo = createRepo();
    const git = createGitWorkspace({
      env: { ...hermeticEnv(), PATH: "" },
      gitPath: gitPathForTests(),
    });
    await expect(
      git.openPullRequest(repo.dir, { title: "t", body: "b", draft: false }),
    ).rejects.toMatchObject({ code: "not_found", name: "GitError" });
  });
});
