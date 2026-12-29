import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger } from "@/lib/logger.js";

import { continueKeptBranch } from "./keptBranch.js";

describe("continueKeptBranch", () => {
  const prior = { reason: "r", issues: [], branch: "old", baseRef: "base" };
  const logger = getLogger("test");

  it("checks the kept branch out again, with the commit it started from", async () => {
    const createWorktree = vi.fn(async () => undefined);
    const git = { createWorktree } as unknown as WorkspaceGit;

    const result = await continueKeptBranch(
      { git, logger },
      { projectPath: "p", path: "w", prior, newBranch: "new" },
    );

    expect(result).toEqual({ path: "w", branch: "old", baseRef: "base" });
    expect(createWorktree).toHaveBeenCalledWith("p", {
      path: "w",
      branch: "old",
      baseRef: "old",
      existingBranch: true,
    });
  });

  it("branches from the kept tip when the branch is checked out elsewhere", async () => {
    const createWorktree = vi.fn(async () => undefined);
    createWorktree.mockRejectedValueOnce(new Error("already used by worktree"));
    const git = { createWorktree } as unknown as WorkspaceGit;

    const result = await continueKeptBranch(
      { git, logger },
      { projectPath: "p", path: "w", prior, newBranch: "new" },
    );

    expect(result).toEqual({ path: "w", branch: "new", baseRef: "base" });
    expect(createWorktree).toHaveBeenLastCalledWith("p", {
      path: "w",
      branch: "new",
      baseRef: "old",
    });
  });

  it("gives up when the branch is gone, and when nothing was kept", async () => {
    const createWorktree = vi.fn(async () => {
      throw new Error("invalid reference");
    });
    const git = { createWorktree } as unknown as WorkspaceGit;
    const request = { projectPath: "p", path: "w", newBranch: "new" };

    await expect(continueKeptBranch({ git, logger }, { ...request, prior })).resolves.toBeNull();
    await expect(
      continueKeptBranch({ git, logger }, { ...request, prior: { reason: "r", issues: [] } }),
    ).resolves.toBeNull();
    expect(createWorktree).toHaveBeenCalledTimes(2);
  });
});
