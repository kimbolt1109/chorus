import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { branchNameFor } from "@/domain/git/branchNames.js";

import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(removeTempDirs);

describe("branchNameFor against real git", () => {
  const slugs: Array<[string, string]> = [
    ["plain words", "Fix the login bug"],
    ["unicode, slashes and dots", "ünïcödé / slashes \\ and ..dots.."],
    ["a .lock ending", "ends-with.lock"],
    ["ref syntax characters", "@{weird}~^:?*[name]"],
    ["a leading dash", "-leading-dash"],
    ["200 characters", "x".repeat(200)],
    ["only spaces", "   "],
    ["a reserved Windows name", "CON"],
  ];

  it.each(slugs)(
    "builds a branch git accepts and can create a worktree on, for %s",
    async (_label, slug) => {
      const repo = createRepo();
      const name = branchNameFor("task", slug, "Run.1/ab");
      expect(name.length).toBeLessThanOrEqual(60);
      expect(() => repo.git("check-ref-format", "--branch", name)).not.toThrow();
      const git = createWorkspaceForTests();
      await git.createWorktree(repo.dir, {
        path: join(createTempDir("chorus worktrees "), "wt"),
        branch: name,
        baseRef: "HEAD",
      });
      expect((await git.branches(repo.dir)).branches).toContain(name);
    },
  );
});
