import { existsSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { ValidationError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeletedWorktrees } from "@/domain/threads/deletedWorktrees.js";
import { GitError } from "@/infrastructure/git-core/gitError.js";
import type { ToolRunner } from "@/infrastructure/git-core/gitRunner.js";
import { createToolRunners } from "@/infrastructure/git-core/gitTools.js";
import { createWorktree, removeWorktree } from "@/infrastructure/git/gitWorktrees.js";

import {
  createBareRemote,
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  gitPathForTests,
  hermeticEnv,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";
import { leaveHalfMade } from "@tests/support/halfMade.js";
import { holdOpen } from "@tests/support/holdOpen.js";
import { recordingLogger } from "@tests/support/loggers.js";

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

  it("sets a clean worktree aside, ignored files included, and frees its branch", async () => {
    const repo = createRepo();
    repo.write(".gitignore", "cache/\n");
    repo.commit("ignore");
    const parent = createTempDir("chorus worktrees ");
    const [path, aside] = [join(parent, "clean"), join(parent, ".deleted", "1")];
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/clean", baseRef: "main" });
    repoAt(path).write("cache/file.txt", "1\n");
    repoAt(path).write("new.txt", "1\n");

    await expect(git.setAsideCleanWorktree(repo.dir, path, aside)).rejects.toThrow(
      "It has changes that are not committed.",
    );
    expect(existsSync(join(path, "cache/file.txt"))).toBe(true);

    rmSync(join(path, "new.txt"));
    await git.setAsideCleanWorktree(repo.dir, path, aside);
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(parent, ".deleted"))).toEqual(["1"]);
    expect(existsSync(join(aside, "cache/file.txt"))).toBe(true);
    expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
    repo.git("branch", "--delete", "chorus/task/clean");
  });

  it("keeps the record of a worktree on a disk that is not connected", async () => {
    const repo = createRepo();
    const parent = createTempDir("chorus worktrees ");
    const [clean, away] = [join(parent, "clean"), join(parent, "away")];
    await git.createWorktree(repo.dir, { path: clean, branch: "clean", baseRef: "main" });
    await git.createWorktree(repo.dir, { path: away, branch: "away", baseRef: "main" });
    renameSync(away, `${away} for now`);

    await git.setAsideCleanWorktree(repo.dir, clean, join(parent, ".deleted", "1"));

    renameSync(`${away} for now`, away);
    expect(repo.gitIn(away, "rev-parse", "--abbrev-ref", "HEAD")).toBe("away");
  });

  it("forgets only the worktree it removes, not one on a disk that is not connected", async () => {
    const repo = createRepo();
    const parent = createTempDir("chorus worktrees ");
    const [mine, away] = [join(parent, "mine"), join(parent, "away")];
    await git.createWorktree(repo.dir, { path: mine, branch: "mine", baseRef: "main" });
    await git.createWorktree(repo.dir, { path: away, branch: "away", baseRef: "main" });
    renameSync(away, `${away} for now`);

    await git.removeWorktree(repo.dir, mine);
    await git.removeWorktree(repo.dir, createTempDir("chorus stranger "));

    renameSync(`${away} for now`, away);
    expect(repo.gitIn(away, "rev-parse", "--abbrev-ref", "HEAD")).toBe("away");
    expect((await git.listWorktrees(repo.dir)).map(({ path }) => path)).toEqual([repo.dir, away]);
  });

  it("sets a worktree aside that a closing program still holds open", async () => {
    const repo = createRepo();
    const parent = createTempDir("chorus worktrees ");
    const path = join(parent, "held");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/held", baseRef: "main" });
    await holdOpen(path, 4_000);

    await git.setAsideCleanWorktree(repo.dir, path, join(parent, ".deleted", "1"));

    expect(existsSync(path)).toBe(false);
    expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
  });

  it.runIf(process.platform === "win32")(
    "leaves a worktree whole when a program goes on holding it open",
    async () => {
      const repo = createRepo();
      const parent = createTempDir("chorus worktrees ");
      const path = join(parent, "held");
      await git.createWorktree(repo.dir, { path, branch: "chorus/task/held", baseRef: "main" });
      const release = await holdOpen(path, 60_000);

      try {
        await expect(
          git.setAsideCleanWorktree(repo.dir, path, join(parent, ".deleted", "1")),
        ).rejects.toThrow("A program still has it open.");
        expect(readdirSync(path).sort()).toEqual([".git", "README.md"]);
        expect(repo.gitIn(path, "status", "--porcelain")).toBe("");
      } finally {
        await release();
      }
    },
  );

  it("forgets a worktree whose folder was already deleted by hand", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "vanished");
    await git.createWorktree(repo.dir, { path, branch: "chorus/task/gone-1", baseRef: "HEAD" });
    rmSync(path, { recursive: true, force: true });

    await git.removeWorktree(repo.dir, path);

    expect((await git.listWorktrees(repo.dir)).map((worktree) => worktree.path)).toEqual([
      repo.dir,
    ]);
  });

  describe("with paths longer than Windows allows by default", () => {
    const deep = ["a", "b", "c"].map((letter) => letter.repeat(90)).join("/");

    it("makes, reads, copies and removes a worktree", async () => {
      const repo = createRepo();
      repo.git("config", "core.longpaths", "true");
      repo.write(`${deep}/tracked.txt`, "1\n");
      repo.write(".gitignore", "node_modules/\n");
      repo.commit("deep");
      repo.git("config", "--unset", "core.longpaths");
      const path = join(createTempDir("chorus worktrees "), "deep");

      await git.createWorktree(repo.dir, { path, branch: "chorus/task/deep", baseRef: "main" });
      repoAt(path).write(`${deep}/new.txt`, "not committed\n");
      repoAt(path).write(`node_modules/${deep}/index.js`, "1\n");

      expect(await git.uncommittedPaths(path)).toEqual([`${deep}/new.txt`]);
      const copy = await git.createCheckpoint(path, "copy", "kept");
      const saved = ["show", `${copy}:${deep}/new.txt`];
      expect(repo.git("-c", "core.longpaths=true", ...saved)).toBe("not committed");
      await git.removeWorktree(repo.dir, path);
      expect(existsSync(path)).toBe(false);
      expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
      expect(() => repo.git("config", "--get", "core.longpaths")).toThrow();
    });
  });

  describe("what git leaves of a worktree it removed", () => {
    function linked(worktreesDir: string) {
      const repo = createRepo();
      repo.write(".gitignore", "node_modules\n");
      repo.commit("ignore");
      const modules = repoAt(createTempDir("chorus owner "));
      modules.write("lib/index.js", "1\n");
      const path = join(createTempDir("chorus worktrees "), "linked");
      const add = async () => {
        await git.createWorktree(repo.dir, { path, branch: "linked", baseRef: "main" });
        symlinkSync(modules.dir, join(path, "node_modules"), "junction");
      };
      const workspace = createWorkspaceForTests({ worktreesDir: worktreesDir || dirname(path) });
      return { repo, modules, path, add, workspace };
    }

    it("is deleted, but nothing a link in it points to", async () => {
      const { repo, modules, path, add, workspace } = linked("");
      await add();

      await workspace.removeWorktree(repo.dir, path);

      expect(existsSync(path)).toBe(false);
      await vi.waitFor(() => expect(readdirSync(join(dirname(path), ".deleted"))).toEqual([]), {
        timeout: 20_000,
      });
      expect(modules.exists("lib/index.js")).toBe(true);
    });

    it.runIf(process.platform === "win32")(
      "stays when the folder is not below Uriel's own",
      async () => {
        const { repo, path, add, workspace } = linked(createTempDir("chorus other "));
        await add();

        await workspace.removeWorktree(repo.dir, path);

        expect(readdirSync(path)).toEqual(["node_modules"]);
      },
    );

    it.runIf(process.platform === "win32")(
      "goes but for what a program holds open, which goes when that has ended",
      async () => {
        const { repo, path, workspace } = linked("");
        await git.createWorktree(repo.dir, { path, branch: "held", baseRef: "main" });
        repoAt(path).write("node_modules/big/index.js", "1\n");
        repoAt(path).write("node_modules/tool/index.js", "1\n");
        const release = await holdOpen(join(path, "node_modules", "tool"), 60_000);

        try {
          await workspace.removeWorktree(repo.dir, path);

          expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
          expect(readdirSync(join(path, "node_modules"), { recursive: true })).toEqual(["tool"]);
        } finally {
          await release();
        }
        await vi.waitFor(() => expect(existsSync(path)).toBe(false), { timeout: 20_000 });
      },
    );
  });

  it("does not wait until the files of a removed worktree are deleted, as making one would", async () => {
    const repo = createRepo();
    const worktreesDir = createTempDir("chorus worktrees ");
    const path = join(worktreesDir, "large");
    await git.createWorktree(repo.dir, { path, branch: "large", baseRef: "main" });
    repoAt(path).write("node_modules/big/index.js", "1\n");
    const deleting = vi.spyOn(DeletedWorktrees.prototype, "deleteFiles").mockResolvedValue();

    try {
      await createWorkspaceForTests({ worktreesDir }).removeWorktree(repo.dir, path);

      expect(existsSync(path)).toBe(false);
      expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
      expect(deleting).toHaveBeenCalledTimes(1);
      expect(repoAt(deleting.mock.calls[0]![0]).exists("node_modules/big/index.js")).toBe(true);
    } finally {
      deleting.mockRestore();
    }
  });

  describe.runIf(process.platform === "win32")("a worktree that a program has open", () => {
    async function heldWorktree(beforeRemoval: (path: string) => void) {
      const repo = createRepo();
      const worktreesDir = createTempDir("chorus worktrees ");
      const path = join(worktreesDir, "team-1", "held");
      await git.createWorktree(repo.dir, { path, branch: "held", baseRef: "main" });
      repoAt(path).write("node_modules/big/index.js", "1\n");
      repoAt(path).write("node_modules/tool/index.js", "1\n");
      const { git: real } = createToolRunners({ env: hermeticEnv(), gitPath: gitPathForTests() });
      const runner: ToolRunner = {
        ...real,
        run: async (args, options) => {
          if (args[0] === "worktree" && args[1] === "remove") beforeRemoval(path);
          return real.run(args, options);
        },
      };
      const release = await holdOpen(join(path, "node_modules", "tool"), 60_000);
      const deleted = new DeletedWorktrees(worktreesDir, recordingLogger().logger);
      const remove = () => removeWorktree(runner, repo.dir, path, deleted);
      return { repo, path, release, remove };
    }

    it("leaves git only that part to delete, while others wait for their turn", async () => {
      const left: string[] = [];
      const { repo, release, remove } = await heldWorktree((path) => {
        left.push(...readdirSync(path, { recursive: true }).map(String).sort());
      });

      try {
        await remove();

        expect(left).toEqual([".git", "node_modules", join("node_modules", "tool")]);
        expect(await git.listWorktrees(repo.dir)).toHaveLength(1);
      } finally {
        await release();
      }
    });

    it("has all its files again when git refuses to remove it", async () => {
      const { repo, path, release, remove } = await heldWorktree(() => {
        throw new GitError("git worktree failed", { stderr: "fatal: refused" });
      });

      try {
        await expect(remove()).rejects.toThrow("refused");

        expect(repo.gitIn(path, "status", "--porcelain")).toBe("?? node_modules/");
        expect(repoAt(path).exists("node_modules/big/index.js")).toBe(true);
        expect(repoAt(path).exists("node_modules/tool/index.js")).toBe(true);
      } finally {
        await release();
      }
    });
  });

  it("leaves the files of a worktree that has lost its .git file, as git does", async () => {
    const repo = createRepo();
    const worktreesDir = createTempDir("chorus worktrees ");
    const path = join(worktreesDir, "lost");
    await git.createWorktree(repo.dir, { path, branch: "lost", baseRef: "main" });
    repoAt(path).write("draft.txt", "not committed\n");
    rmSync(join(path, ".git"));

    const removal = createWorkspaceForTests({ worktreesDir }).removeWorktree(repo.dir, path);

    await expect(removal).rejects.toBeInstanceOf(GitError);
    expect(repoAt(path).read("draft.txt")).toBe("not committed\n");
  });

  it("clears away what git left when it was stopped in the middle of making a worktree", async () => {
    const repo = createRepo();
    const path = join(createTempDir("chorus worktrees "), "half");
    const { git: runner } = createToolRunners({ env: hermeticEnv(), gitPath: gitPathForTests() });
    const stopped: ToolRunner = {
      ...runner,
      run: async (args, options) => {
        const done = await runner.run(args, options);
        if (args[1] !== "add") return done;
        leaveHalfMade(path, "README.md");
        throw new GitError("git worktree timed out after 120000 ms", {});
      },
    };

    const making = createWorktree(stopped, repo.dir, { path, branch: "half", baseRef: "main" });

    await expect(making).rejects.toThrow("timed out");
    expect(existsSync(path)).toBe(false);
    await git.createWorktree(repo.dir, {
      path,
      branch: "half",
      baseRef: "half",
      existingBranch: true,
    });
    expect(repoAt(path).exists("README.md")).toBe(true);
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
