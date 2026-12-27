import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { clearRunFolder, removeTaskFolders } from "@/domain/teams/taskFolders.js";
import { DeletedWorktrees } from "@/domain/threads/deletedWorktrees.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";
import { holdOpen } from "@tests/support/holdOpen.js";
import { recordingLogger } from "@tests/support/loggers.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT = { timeout: 20_000 };
const RUN = "run-1";

afterEach(removeTempDirs);

/** A task's worktree with links to a folder of the owner's: new, ignored, and in place of its own. */
async function linkedWorktree() {
  const repo = createRepo();
  repo.write(".gitignore", "node_modules\n");
  repo.write("data/a.txt", "the project's\n");
  repo.commit("project");
  const owners = repoAt(createTempDir("chorus owner "));
  owners.write("a.txt", "the owner's\n");
  owners.write("deep/mine.txt", "hours of work\n");
  const worktreesDir = createTempDir("chorus worktrees ");
  const path = join(worktreesDir, `team-${RUN}`, "alpha-a1");
  const git = createWorkspaceForTests({ worktreesDir });
  await git.createWorktree(repo.dir, { path, branch: "alpha", baseRef: "main" });
  rmSync(join(path, "data"), { recursive: true });
  for (const link of ["shared", "new/inner", "node_modules/pkg", "data"]) {
    mkdirSync(dirname(join(path, link)), { recursive: true });
    symlinkSync(owners.dir, join(path, link), "junction");
  }
  const expectKept = () => {
    expect(readdirSync(owners.dir, { recursive: true }).map(String).sort()).toEqual([
      "a.txt",
      "deep",
      join("deep", "mine.txt"),
    ]);
    expect(owners.read("a.txt")).toBe("the owner's\n");
  };
  const { logger } = recordingLogger();
  const waiting = join(worktreesDir, ".deleted");
  return { repo, git, path, worktreesDir, waiting, logger, expectKept };
}

describe("the owner's files behind links in a folder that goes", () => {
  it("stay when git removes the worktree by itself", async () => {
    const { repo, path, expectKept } = await linkedWorktree();
    await createWorkspaceForTests().removeWorktree(repo.dir, path);
    expectKept();
  });

  it("stay when the worktree is moved aside and deleted afterwards", async () => {
    const { repo, git, path, waiting, expectKept } = await linkedWorktree();
    await git.removeWorktree(repo.dir, path);
    await vi.waitFor(() => expect(readdirSync(waiting)).toEqual([]), WAIT);
    expect(existsSync(path)).toBe(false);
    expectKept();
  });

  it.runIf(process.platform === "win32")(
    "stay when a program has part of it open, and its files are taken out one by one",
    async () => {
      const { repo, git, path, waiting, expectKept } = await linkedWorktree();
      mkdirSync(join(path, "new", "tool"));
      const release = await holdOpen(join(path, "new", "tool"), 60_000);
      try {
        await git.removeWorktree(repo.dir, path);
        expect(readdirSync(path)).toContain("new");
        expectKept();
      } finally {
        await release();
      }
      await vi.waitFor(() => expect(existsSync(path)).toBe(false), WAIT);
      await vi.waitFor(() => expect(readdirSync(waiting)).toEqual([]), WAIT);
      expectKept();
    },
  );

  it("stay when Uriel deletes at its start what the last one had not", async () => {
    const { path, worktreesDir, waiting, logger, expectKept } = await linkedWorktree();
    const last = new DeletedWorktrees(worktreesDir, logger);
    await last.takeFiles(path);
    const left = join(worktreesDir, `team-${RUN}`, "beta-a1");
    mkdirSync(left, { recursive: true });
    repoAt(left).write(".uriel-removed", "");
    symlinkSync(join(waiting, readdirSync(waiting)[0]!, "shared"), join(left, "j"), "junction");

    await new DeletedWorktrees(worktreesDir, logger).deleteLeftBehind();

    expect(readdirSync(waiting)).toEqual([]);
    expect(existsSync(left)).toBe(false);
    expectKept();
  });

  it("stay when a run is cleaned up, which keeps a copy of the folder first", async () => {
    const { repo, git, path, worktreesDir, waiting, logger, expectKept } = await linkedWorktree();
    const posts: string[] = [];
    const persistence = { postSystem: (_: string, text: string) => posts.push(text) };
    const deps = { git, logger, persistence, worktreesDir };

    await removeTaskFolders(deps, RUN, repo.dir, [path]);
    await clearRunFolder(deps, RUN, repo.dir);

    await vi.waitFor(() => expect(readdirSync(waiting)).toEqual([]), WAIT);
    expect(existsSync(path)).toBe(false);
    expect(posts).toEqual([expect.stringContaining("are kept in commit")]);
    expectKept();
  });
});
