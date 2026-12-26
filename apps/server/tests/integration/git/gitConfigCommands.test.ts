import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRepo,
  createWorkspaceForTests,
  removeTempDirs,
  type TempRepo,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

/** A repository whose own .git/config names a program for git to ask about changed files. */
function repoWithFsmonitor(): { repo: TempRepo; ran: () => boolean } {
  const repo = createRepo();
  repo.git("config", "core.fsmonitor", "echo ran >> .git/ran.txt; false");
  return { repo, ran: () => repo.exists(".git/ran.txt") };
}

describe("a program named in a project's .git/config", () => {
  it("is run by plain git, which is what makes the tests below mean something", () => {
    const { repo, ran } = repoWithFsmonitor();
    repo.git("status");
    expect(ran()).toBe(true);
  });

  it("is not run when Uriel reads the status, a snapshot or a diff", async () => {
    const { repo, ran } = repoWithFsmonitor();
    repo.write("README.md", "# edited\n");

    const status = await git.status(repo.dir);
    await git.snapshot(repo.dir);
    await git.diffStat(repo.dir, "HEAD", "worktree");

    expect(status.files.map((file) => file.path)).toEqual(["README.md"]);
    expect(ran()).toBe(false);
  });

  it("is not run when Uriel commits", async () => {
    const { repo, ran } = repoWithFsmonitor();
    repo.write("README.md", "# edited\n");

    await git.commitAll(repo.dir, "edit");

    expect(ran()).toBe(false);
  });
});
