import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit, WorktreeInfo } from "@/domain/git/workspaceGit.js";
import type { Store } from "@/domain/persistence/store.js";
import { getLogger } from "@/lib/logger.js";
import { aProject, aProviderEntry, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";

import { canMergeAgain, canResumeReview, keepFailedWork } from "./failedWork.js";

const WORKTREE = { path: "/wt/alpha", branch: "chorus/task/alpha", baseRef: "base" };

interface Setup {
  listed?: boolean;
  detached?: boolean;
  /** Files changed on disk. */
  settings?: string[];
  head?: string;
  /** Files the folder holds that its commit does not. */
  edited?: string[];
  /** The run's only agent loads the project .env. */
  readsEnv?: boolean;
  /** The worker's thread was deleted. */
  isDeleted?: boolean;
  /** Where the task's branch left the run's; null when the branch is gone. */
  parted?: string | null;
}

function setup(options: Setup = {}) {
  const commitAll = vi.fn(async () => "commit");
  const lockWorktree = vi.fn(async () => undefined);
  const branch = options.detached === true ? null : WORKTREE.branch;
  const listed: WorktreeInfo[] =
    options.listed === false ? [] : [{ path: WORKTREE.path, branch } as WorktreeInfo];
  const git = {
    lockWorktree,
    listWorktrees: async () => listed,
    changedOnDisk: async (_cwd: string, _commit: string, paths: string[]) =>
      (options.settings ?? []).filter((file) =>
        paths.some((path) => file === path || file.startsWith(`${path}/`)),
      ),
    commitAll,
    headCommit: async () => options.head ?? "seen",
    mergeBase: async () => options.parted ?? null,
    diff: async () => ({ files: (options.edited ?? []).map((path) => ({ path })) }),
  } as unknown as WorkspaceGit;
  const thread = aThread({ id: "th", worktree: WORKTREE });
  const store = {
    getThread: () => (options.isDeleted === true ? null : thread),
    listRuns: () => [],
  } as unknown as Store;
  const entry = aProviderEntry();
  const capabilities = { ...entry.capabilities, readsProjectEnvFile: options.readsEnv === true };
  const providers = { getEntry: () => ({ ...entry, capabilities }) };
  const folderSettings = folderSettingsFor(git);
  const deps = { git, folderSettings, store, providers, logger: getLogger("test") };
  return { deps, commitAll, lockWorktree };
}

const run = aTeamRun({ id: "run" });
const project = aProject({});

function failedTask(overrides: Parameters<typeof aTeamTask>[0] = {}) {
  return aTeamTask({
    status: "escalated",
    escalation: "broke",
    activeThreadId: "th",
    branch: WORKTREE.branch,
    ...overrides,
  });
}

describe("keepFailedWork", () => {
  it("commits what the worker left and keeps its branch", async () => {
    const { deps, commitAll } = setup();

    const { prior, unsaved } = await keepFailedWork(deps, run, project, failedTask());

    expect(unsaved).toBeNull();
    expect(commitAll).toHaveBeenCalledWith(WORKTREE.path, expect.stringContaining("retry"));
    expect(prior).toMatchObject({ reason: "broke", branch: WORKTREE.branch, baseRef: "base" });
  });

  it("keeps the branch but commits nothing when git no longer lists the folder on it", async () => {
    const { deps, commitAll } = setup({ listed: false });

    const { prior } = await keepFailedWork(deps, run, project, failedTask());

    expect(commitAll).not.toHaveBeenCalled();
    expect(prior.branch).toBe(WORKTREE.branch);
  });

  it("says which folder holds work that could not be committed, and locks it", async () => {
    const { deps, commitAll, lockWorktree } = setup();
    commitAll.mockRejectedValueOnce(new Error("pre-commit hook failed"));

    const { prior, unsaved } = await keepFailedWork(deps, run, project, failedTask());

    expect(unsaved).toEqual({ path: WORKTREE.path, error: "pre-commit hook failed" });
    expect(prior.uncommittedLeft).toBe(true);
    expect(lockWorktree).toHaveBeenCalledWith(project.path, WORKTREE.path, expect.any(String));
  });

  it("keeps and locks a folder that left the task branch, committing nothing in it", async () => {
    const { deps, commitAll, lockWorktree } = setup({ detached: true });

    const { prior, unsaved } = await keepFailedWork(deps, run, project, failedTask());

    expect(commitAll).not.toHaveBeenCalled();
    expect(lockWorktree).toHaveBeenCalledWith(project.path, WORKTREE.path, expect.any(String));
    expect(unsaved).toMatchObject({ path: WORKTREE.path });
    expect(prior).toMatchObject({ branch: WORKTREE.branch, uncommittedLeft: true });
  });

  it("keeps what the retry before it kept when no worker got a folder since", async () => {
    const { deps, commitAll } = setup();
    const priorAttempt = { reason: "first", issues: [], branch: "old", baseRef: "base" };
    const task = failedTask({ activeThreadId: null, branch: null, priorAttempt });

    const { prior } = await keepFailedWork(deps, run, project, task);

    expect(prior).toMatchObject({ reason: "broke", branch: "old", baseRef: "base" });
    expect(commitAll).not.toHaveBeenCalled();
  });

  it("keeps the branch of a worker whose thread was deleted, and says when that is gone too", async () => {
    const keep = (parted: string | null) =>
      keepFailedWork(setup({ isDeleted: true, parted }).deps, run, project, failedTask());

    const kept = await keep("fork");
    expect(kept.prior).toMatchObject({ branch: WORKTREE.branch, baseRef: "fork" });
    expect(kept.lostBranch).toBeUndefined();

    const lost = await keep(null);
    expect(lost.prior.branch).toBeUndefined();
    expect(lost.lostBranch).toBe(WORKTREE.branch);
  });

  it("keeps the branch after a changed .env that no agent of the run loads", async () => {
    const { prior, unsaved } = await keepFailedWork(
      setup({ settings: [".env"] }).deps,
      run,
      project,
      failedTask(),
    );

    expect(unsaved).toBeNull();
    expect(prior.branch).toBe(WORKTREE.branch);
  });

  it("starts over, naming and keeping the folder, after a .env an agent would load", async () => {
    const { deps, commitAll, lockWorktree } = setup({ settings: [".env"], readsEnv: true });

    const { prior, unsaved } = await keepFailedWork(deps, run, project, failedTask());

    expect(prior.branch).toBeUndefined();
    expect(commitAll).not.toHaveBeenCalled();
    expect(lockWorktree).toHaveBeenCalled();
    expect(unsaved?.path).toBe(WORKTREE.path);
    expect(unsaved?.error).toContain(".env");
    expect(unsaved?.error).toContain(WORKTREE.branch);
  });

  it("keeps the branch and nothing of the folder when a check left something there", async () => {
    const { deps, commitAll } = setup({ settings: [".env"], readsEnv: true });

    const task = failedTask({ checkLeft: true });
    const { prior, unsaved } = await keepFailedWork(deps, run, project, task);

    expect(prior).toMatchObject({ branch: WORKTREE.branch, baseRef: "base" });
    expect(unsaved).toBeNull();
    expect(commitAll).not.toHaveBeenCalled();
  });

  it("starts over when the branch did not merge, the folder's settings changed, or a retry must", async () => {
    const plain = setup();
    const edited = setup({ settings: [".claude/settings.json"] });
    const tasks = [failedTask({ unmergeable: true }), failedTask({ freshRetry: true })];

    for (const task of tasks) {
      expect((await keepFailedWork(plain.deps, run, project, task)).prior.branch).toBeUndefined();
    }
    const skipped = await keepFailedWork(edited.deps, run, project, failedTask());
    expect(skipped.prior.branch).toBeUndefined();
    expect(plain.commitAll).not.toHaveBeenCalled();
    expect(edited.commitAll).not.toHaveBeenCalled();
  });
});

describe("canMergeAgain", () => {
  it("is true only for finished work whose merge was cut short, and without a note", () => {
    const cut = failedTask({ mergeGap: true });

    expect(canMergeAgain(cut, "")).toBe(true);
    expect(canMergeAgain(cut, "Use tabs")).toBe(false);
    expect(canMergeAgain({ ...cut, branch: null }, "")).toBe(false);
    expect(canMergeAgain(failedTask({ unmergeable: true }), "")).toBe(false);
  });
});

describe("canResumeReview", () => {
  const result = { summary: "done", filesChanged: [], checks: [], openQuestions: [] };
  const gap = () => failedTask({ reviewGap: true, reviewedCommit: "seen", result, reviewRound: 1 });

  it("is true for a round that lost a reviewer while the work stands as they saw it", async () => {
    await expect(canResumeReview(setup().deps, gap(), "")).resolves.toBe(true);
  });

  it("is false with a note, with moved work, or for any other failure", async () => {
    await expect(canResumeReview(setup().deps, gap(), "Use tabs")).resolves.toBe(false);
    await expect(canResumeReview(setup({ head: "moved" }).deps, gap(), "")).resolves.toBe(false);
    await expect(canResumeReview(setup().deps, failedTask(), "")).resolves.toBe(false);
  });

  it("is false for a solo task with uncommitted edits, so the retry commits them", async () => {
    await expect(canResumeReview(setup({ edited: ["a.txt"] }).deps, gap(), "")).resolves.toBe(
      false,
    );
  });

  it("refuses to retry a staged task over edits its reset would delete", async () => {
    const staged = gap();
    staged.planned = { ...staged.planned, topology: "pipeline" };

    await expect(canResumeReview(setup({ edited: ["a.txt"] }).deps, staged, "")).rejects.toThrow(
      "a.txt",
    );
    await expect(canResumeReview(setup().deps, staged, "")).resolves.toBe(true);
  });
});
