import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ConflictError, type Thread } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import type {
  CreateTeamThreadOptions,
  TeamTurnOutcome,
  ThreadServicePort,
} from "@/domain/threads/threadPorts.js";
import { aProject, aProviderEntry, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

import { TeamIntegration } from "./teamIntegration.js";
import type { CheckCommandRunner } from "./teamPorts.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  removeTempDirs();
});

function createFakeProviders(): ProviderRegistryPort {
  const entry = aProviderEntry("claude-main");
  return {
    listEntries: () => [entry],
    getEntry: () => entry,
    getAdapter: () => {
      throw new Error("unused");
    },
    probe: async () => entry,
    refreshQuota: async () => entry,
    saveProfile: async () => entry,
    removeProfile: async () => ({ ok: true }),
    recordLiveQuota: () => undefined,
    noteTurnSettled: () => undefined,
    startPolling: () => undefined,
    close: async () => undefined,
  };
}

function createFakeThreads(
  onTurn: (thread: Thread, prompt: string) => Promise<TeamTurnOutcome> | TeamTurnOutcome,
): { threads: ThreadServicePort; created: Thread[]; closed: string[] } {
  const created: Thread[] = [];
  const closed: string[] = [];
  const byId = new Map<string, Thread>();
  const threads = {
    createTeamThread(options: CreateTeamThreadOptions): Thread {
      const thread = aThread({
        id: `t-${created.length + 1}`,
        projectId: options.projectId,
        profileId: options.profileId,
        model: options.model,
        mode: options.mode,
        title: options.title,
        worktree: options.worktree,
        team: options.team,
      });
      created.push(thread);
      byId.set(thread.id, thread);
      return thread;
    },
    async runTeamTurn(threadId: string, input: { text: string }): Promise<TeamTurnOutcome> {
      const thread = byId.get(threadId);
      if (thread === undefined) throw new Error(`missing thread ${threadId}`);
      return onTurn(thread, input.text);
    },
    async closeThreadSession(threadId: string): Promise<void> {
      closed.push(threadId);
    },
  } as unknown as ThreadServicePort;
  return { threads, created, closed };
}

describe("TeamIntegration", () => {
  it("merges clean task branches and finishes with merge or keep_branch", async () => {
    const repo = createRepo();
    const worktreesDir = createTempDir("chorus wt ");
    const git = createWorkspaceForTests();
    const baseRef = repo.git("rev-parse", "HEAD");
    const project = aProject({ path: repo.dir, defaultMode: "full" });
    const run = aTeamRun({
      id: "run-1",
      baseRef,
      baseBranch: "main",
      integrationBranch: "chorus/team/demo-run-1",
    });

    const taskWt = join(worktreesDir, "task-a");
    await git.createWorktree(repo.dir, {
      path: taskWt,
      branch: "chorus/task/a-1",
      baseRef,
    });
    writeFileSync(join(taskWt, "feature.txt"), "hello feature\n");
    await git.commitAll(taskWt, "add feature");

    const { threads } = createFakeThreads(() => ({
      runId: "r-1",
      status: "completed",
      finalText: "ok",
      failure: null,
      tokens: null,
    }));
    const checkRunner: CheckCommandRunner = {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "all green" }),
    };

    const integration = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir,
    });

    const merged = await integration.mergeTaskBranch(
      run,
      project,
      aTeamTask({ id: "a", branch: "chorus/task/a-1" }),
    );
    expect(merged.ok).toBe(true);

    const kept = await integration.finishRun(run, repo.dir, "keep_branch");
    expect(kept.commit).toBeTruthy();
    expect(kept.url).toBeNull();

    const finished = await integration.finishRun(run, repo.dir, "merge");
    expect(finished.commit).toBeTruthy();
    expect(finished.url).toBeNull();
    expect(repo.read("feature.txt")).toBe("hello feature\n");
  });

  it("knows from the branch whether a run has merged work", async () => {
    const repo = createRepo();
    const worktreesDir = createTempDir("chorus wt ");
    const git = createWorkspaceForTests();
    const baseRef = repo.git("rev-parse", "HEAD");
    const integration = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads: createFakeThreads(() => Promise.reject(new Error("unused"))).threads,
      checkRunner: { run: () => Promise.reject(new Error("unused")) },
      providers: createFakeProviders(),
      worktreesDir,
    });
    const run = aTeamRun({ id: "run-1", baseRef, integrationBranch: "chorus/team/run-1" });
    expect(await integration.hasMergedWork(run, repo.dir)).toBe(false);

    const folder = await integration.ensureIntegrationWorktree(run, repo.dir);
    expect(await integration.hasMergedWork(run, repo.dir)).toBe(false);

    writeFileSync(join(folder, "feature.txt"), "feature\n");
    await git.commitAll(folder, "merged");
    expect(await integration.hasMergedWork(run, repo.dir)).toBe(true);
    // A helper's own commit, which is thrown away again.
    const unexamined = { ...run, unexaminedFrom: baseRef };
    expect(await integration.hasMergedWork(unexamined, repo.dir)).toBe(false);
  });

  it("spawns a resolver on merge conflict, commits resolution, and aborts when left unresolved", async () => {
    const repo = createRepo();
    repo.write("shared.txt", "base\n");
    const baseRef = repo.commit("add shared");
    const worktreesDir = createTempDir("chorus wt ");
    const git = createWorkspaceForTests();
    const project = aProject({ path: repo.dir, defaultMode: "full" });
    const run = aTeamRun({
      id: "run-conflict",
      baseRef,
      baseBranch: "main",
      integrationBranch: "chorus/team/conflict-1",
    });

    const wt1 = join(worktreesDir, "t1");
    await git.createWorktree(repo.dir, { path: wt1, branch: "chorus/task/t1", baseRef });
    writeFileSync(join(wt1, "shared.txt"), "from task 1\n");
    await git.commitAll(wt1, "task 1 edit");

    const wt2 = join(worktreesDir, "t2");
    await git.createWorktree(repo.dir, { path: wt2, branch: "chorus/task/t2", baseRef });
    writeFileSync(join(wt2, "shared.txt"), "from task 2\n");
    await git.commitAll(wt2, "task 2 edit");

    // Case 1: Resolver leaves markers behind -> merge aborted and returns ok: false
    const failingFake = createFakeThreads(() => ({
      runId: "r-fail",
      status: "completed",
      finalText: "forgot to edit",
      failure: null,
      tokens: null,
    }));
    const checkRunner: CheckCommandRunner = {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "" }),
    };
    const integrationFail = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads: failingFake.threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir,
    });

    const first = await integrationFail.mergeTaskBranch(
      run,
      project,
      aTeamTask({ id: "t1", branch: "chorus/task/t1" }),
    );
    expect(first.ok).toBe(true);

    const unresolved = await integrationFail.mergeTaskBranch(
      run,
      project,
      aTeamTask({ id: "t2", branch: "chorus/task/t2" }),
    );
    expect(unresolved.ok).toBe(false);
    if (!unresolved.ok) expect(unresolved.conflicts).toContain("shared.txt");
    expect(failingFake.closed).toHaveLength(1);

    // Case 2: Resolver cleanly resolves conflict markers -> commits successfully
    const resolvingFake = createFakeThreads((thread) => {
      expect(thread.team?.role).toBe("resolver");
      expect(thread.mode).toBe("full");
      writeFileSync(join(thread.worktree!.path, "shared.txt"), "from task 1\nfrom task 2\n");
      return {
        runId: "r-ok",
        status: "completed",
        finalText: "resolved",
        failure: null,
        tokens: null,
      };
    });
    const integrationOk = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads: resolvingFake.threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir,
    });

    const resolved = await integrationOk.mergeTaskBranch(
      run,
      project,
      aTeamTask({ id: "t2", branch: "chorus/task/t2" }),
    );
    expect(resolved.ok).toBe(true);
    expect(resolvingFake.closed).toHaveLength(1);

    await integrationOk.finishRun(run, repo.dir, "merge");
    expect(repo.read("shared.txt")).toBe("from task 1\nfrom task 2\n");
  });

  it("runs integration checks and spawns fixer attempts up to maxFixerAttempts", async () => {
    const repo = createRepo();
    const baseRef = repo.git("rev-parse", "HEAD");
    const worktreesDir = createTempDir("chorus wt ");
    const git = createWorkspaceForTests();
    const project = aProject({ path: repo.dir, checkCommand: "pnpm test", defaultMode: "edits" });
    const run = aTeamRun({
      id: "run-check",
      baseRef,
      baseBranch: "main",
      integrationBranch: "chorus/team/check-1",
    });

    let checkCalls = 0;
    const checkRunner: CheckCommandRunner = {
      run: async (_cwd, command) => {
        checkCalls += 1;
        if (checkCalls === 1) {
          return { command, passed: false, exitCode: 1, tail: "FAIL test.ts" };
        }
        return { command, passed: true, exitCode: 0, tail: "PASS test.ts" };
      },
    };
    const fake = createFakeThreads((thread, prompt) => {
      expect(thread.team?.role).toBe("fixer");
      expect(thread.mode).toBe("edits"); // clamped by project.defaultMode
      expect(prompt).toContain("FAIL test.ts");
      writeFileSync(join(thread.worktree!.path, "fixed.txt"), "patched\n");
      return {
        runId: "r-fix",
        status: "completed",
        finalText: "fixed",
        failure: null,
        tokens: null,
      };
    });

    const integration = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads: fake.threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir,
    });

    const output = await integration.runIntegrationChecks(run, project, []);
    expect(output).toEqual({ command: "pnpm test", passed: true, tail: "PASS test.ts" });
    expect(checkCalls).toBe(2);
    expect(fake.created).toHaveLength(1);
    expect(fake.closed).toHaveLength(1);
  });

  it("throws ConflictError and aborts when finishing merge conflicts with base branch", async () => {
    const repo = createRepo();
    repo.write("conflict.txt", "initial\n");
    const baseRef = repo.commit("initial conflict file");
    const worktreesDir = createTempDir("chorus wt ");
    const git = createWorkspaceForTests();
    const run = aTeamRun({
      id: "run-base-conflict",
      baseRef,
      baseBranch: "main",
      integrationBranch: "chorus/team/base-conflict",
    });

    const { threads } = createFakeThreads(() => ({
      runId: "r-1",
      status: "completed",
      finalText: "ok",
      failure: null,
      tokens: null,
    }));
    const checkRunner: CheckCommandRunner = {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "" }),
    };
    const integration = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir,
    });

    const intPath = await integration.ensureIntegrationWorktree(run, repo.dir);
    writeFileSync(join(intPath, "conflict.txt"), "integration version\n");
    await git.commitAll(intPath, "integration edit");

    repo.write("conflict.txt", "main advanced\n");
    repo.commit("main edit");

    await expect(integration.finishRun(run, repo.dir, "merge")).rejects.toThrow(ConflictError);
    expect((await git.status(repo.dir)).files).toEqual([]);
  });

  it("pushes and opens a pull request when finishRun action is pull_request", async () => {
    const folder = join("/wt", "team-pr-1", "integration");
    const git = {
      listWorktrees: vi.fn(async () => [
        { path: folder, branch: "chorus/team/pr-1", head: "abc123" },
      ]),
      push: vi.fn(async () => undefined),
      removeWorktree: vi.fn(async () => undefined),
      headCommit: vi.fn(async () => "abc123"),
      openPullRequest: vi.fn(async () => ({ url: "https://github.com/org/repo/pull/42" })),
    } as unknown as ReturnType<typeof createWorkspaceForTests>;
    const { threads } = createFakeThreads(() => ({
      runId: "r-1",
      status: "completed",
      finalText: "ok",
      failure: null,
      tokens: null,
    }));
    const checkRunner: CheckCommandRunner = {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "" }),
    };

    const integration = new TeamIntegration({
      git,
      restores: new FolderRestores(git),
      folderSettings: folderSettingsFor(git),
      threads,
      checkRunner,
      providers: createFakeProviders(),
      worktreesDir: "/wt",
    });
    const run = aTeamRun({
      id: "pr-1",
      baseRef: "deadbeef",
      baseBranch: "main",
      integrationBranch: "chorus/team/pr-1",
      summary: "All tasks shipped cleanly.",
    });

    const result = await integration.finishRun(run, "/repo", "pull_request");
    expect(result).toEqual({ commit: "abc123", url: "https://github.com/org/repo/pull/42" });
    expect(git.push).toHaveBeenCalledWith(folder);
    expect(git.openPullRequest).toHaveBeenCalledWith(folder, {
      title: "Ship the feature",
      body: "All tasks shipped cleanly.",
      draft: false,
      base: "main",
    });
  });
});
