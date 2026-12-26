import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ConflictError } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createBareRemote,
  createRepo,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

describe("ThreadService git checkpoints, revert, and git actions (integration)", () => {
  const rigs: ThreadTestRig[] = [];

  function makeRig(...args: Parameters<typeof createThreadTestRig>): ThreadTestRig {
    const rig = createThreadTestRig(...args);
    rigs.push(rig);
    return rig;
  }

  afterEach(async () => {
    for (const rig of rigs.splice(0)) {
      await rig.close();
    }
    removeTempDirs();
  });

  it("takes per-run checkpoints, computes run and thread diffs, and reverts workspace cleanly", async () => {
    const repo = createRepo();
    const rig = makeRig({
      replay: {
        scenarios: [
          {
            id: "write-a",
            title: "Write A",
            match: "^edit-a",
            steps: [{ type: "file_change", path: "a.txt", content: "alpha\n" }],
          },
          {
            id: "write-b",
            title: "Write B",
            match: "^edit-b",
            steps: [{ type: "file_change", path: "b.txt", content: "beta\n" }],
          },
          {
            id: "slow-wait",
            title: "Slow wait",
            match: "hold-open",
            steps: [
              {
                type: "question",
                title: "Pause for revert conflict check",
                questions: [
                  {
                    id: "confirm",
                    prompt: "Continue?",
                    choices: ["yes"],
                    multiSelect: false,
                    allowFreeText: false,
                  },
                ],
              },
              { type: "text", text: "done" },
            ],
          },
        ],
      },
    });
    const project = await rig.projects.addProject({ path: repo.dir });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Checkpoint flow",
      worktree: null,
    });

    const run1 = await rig.threads.send({
      threadId: thread.id,
      text: "edit-a",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(run1.runId)?.status === "completed");
    expect(repo.exists("a.txt")).toBe(true);
    expect(rig.store.getRun(run1.runId)?.checkpointRef).toBe(`${thread.id}/${run1.runId}`);

    const run2 = await rig.threads.send({
      threadId: thread.id,
      text: "edit-b",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(run2.runId)?.status === "completed");
    expect(repo.exists("b.txt")).toBe(true);

    // Run 1 diff sees only a.txt (between run1 checkpoint and run2 checkpoint).
    const diffRun1 = await rig.threads.gitDiff({
      threadId: thread.id,
      scope: "run",
      runId: run1.runId,
    });
    expect(diffRun1.files.map((file) => file.path)).toEqual(["a.txt"]);

    // Run 2 diff sees only b.txt (between run2 checkpoint and current worktree).
    const diffRun2 = await rig.threads.gitDiff({
      threadId: thread.id,
      scope: "run",
      runId: run2.runId,
    });
    expect(diffRun2.files.map((file) => file.path)).toEqual(["b.txt"]);

    // Thread diff sees both a.txt and b.txt.
    const diffThread = await rig.threads.gitDiff({ threadId: thread.id, scope: "thread" });
    expect(diffThread.files.map((file) => file.path).sort()).toEqual(["a.txt", "b.txt"]);

    // Revert to before run 2 -> b.txt removed, a.txt preserved.
    await rig.threads.revert({ threadId: thread.id, runId: run2.runId });
    expect(repo.exists("a.txt")).toBe(true);
    expect(repo.exists("b.txt")).toBe(false);

    // Revert to before run 1 -> a.txt also removed.
    await rig.threads.revert({ threadId: thread.id, runId: run1.runId });
    expect(repo.exists("a.txt")).toBe(false);

    // Revert refuses while thread is active.
    await rig.threads.send({
      threadId: thread.id,
      text: "hold-open",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "waiting");
    await expect(rig.threads.revert({ threadId: thread.id, runId: run1.runId })).rejects.toThrow(
      ConflictError,
    );

    await rig.threads.interrupt({ threadId: thread.id });
    await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "stopped");
  });

  it("starts a fresh thread on an existing worktree in the same project", async () => {
    const repo = createRepo();
    const rig = makeRig();
    const project = await rig.projects.addProject({ path: repo.dir });
    const other = await rig.projects.addProject({ path: createRepo().dir });
    const options = {
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "ask" as const,
    };
    const first = await rig.threads.create({ ...options, title: "First", worktree: {} });
    const worktree = first.worktree;
    if (worktree === null) throw new Error("The first thread needs its own worktree");
    writeFileSync(join(worktree.path, "shared.md"), "Changes from the first thread\n");
    const reuse = { reuseFromThreadId: first.id };
    await expect(
      rig.threads.create({ ...options, projectId: other.id, worktree: reuse }),
    ).rejects.toThrow(/standalone worktree in this project/);

    const fresh = await rig.threads.create({ ...options, title: "Fresh thread", worktree: reuse });
    expect(fresh.id).not.toBe(first.id);
    expect(fresh.parent).toBeNull();
    expect(fresh.nativeSessionId).toBeNull();
    expect(fresh.worktree).toEqual(worktree);
    expect(await rig.git.listWorktrees(repo.dir)).toHaveLength(2);
    const diff = await rig.threads.gitDiff({ threadId: fresh.id, scope: "thread" });
    expect(diff.files.map(({ path }) => path)).toEqual(["shared.md"]);
  });

  it("creates isolated worktree threads and supports git status, commit (with fallback), branches, and push", async () => {
    const repo = createRepo();
    const remote = createBareRemote();
    repo.git("remote", "add", "origin", remote);

    const rig = makeRig({
      replay: {
        scenarios: [
          {
            id: "write-wt",
            title: "Write worktree file",
            match: "add-feature",
            steps: [
              { type: "file_change", path: "feature.ts", content: "export const ok = true;\n" },
            ],
          },
        ],
      },
    });
    const project = await rig.projects.addProject({ path: repo.dir });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Add feature flag",
      worktree: {},
    });

    expect(thread.worktree).not.toBeNull();
    expect(thread.worktree?.branch).toMatch(/^chorus\/thread\/add-feature-/);

    const sent = await rig.threads.send({
      threadId: thread.id,
      text: "add-feature",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(sent.runId)?.status === "completed");

    // Main repo is untouched; worktree has the new file.
    expect(repo.exists("feature.ts")).toBe(false);
    expect(existsSync(join(thread.worktree!.path, "feature.ts"))).toBe(true);
    expect(readFileSync(join(thread.worktree!.path, "feature.ts"), "utf8")).toBe(
      "export const ok = true;\n",
    );

    const status = await rig.threads.gitStatus({ projectId: project.id, threadId: thread.id });
    expect(status.isRepo).toBe(true);
    expect(status.branch).toBe(thread.worktree?.branch);
    expect(status.files.some((file) => file.path === "feature.ts")).toBe(true);

    const diff = await rig.threads.gitDiff({ threadId: thread.id, scope: "thread" });
    expect(diff.files.map((file) => file.path)).toEqual(["feature.ts"]);

    // Commit without message uses concise fallback containing thread title and changed file.
    const committed = await rig.threads.gitCommit({ projectId: project.id, threadId: thread.id });
    expect(committed.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(committed.message).toContain("Add feature flag");
    expect(committed.message).toContain("feature.ts");

    const branches = await rig.threads.gitBranches({ projectId: project.id });
    expect(branches.current).toBe("main");
    expect(branches.branches).toContain(thread.worktree!.branch);

    // Push thread's branch to bare remote.
    expect(await rig.threads.gitPush({ projectId: project.id, threadId: thread.id })).toEqual({
      ok: true,
    });
    const remoteHeads = repo.git("ls-remote", "--heads", "origin", thread.worktree!.branch);
    expect(remoteHeads).toContain(committed.commit);
  });

  it("delegates git.openPullRequest with derived thread title when title is omitted", async () => {
    const repo = createRepo();
    let captured: { cwd: string; title: string; body: string; draft: boolean } | null = null;
    const baseGit = createWorkspaceForTests();
    const rig = makeRig({
      git: {
        ...baseGit,
        openPullRequest: async (cwd, options) => {
          captured = { cwd, title: options.title, body: options.body, draft: options.draft };
          return { url: "https://github.com/org/repo/pull/42" };
        },
      },
    });

    const project = await rig.projects.addProject({ path: repo.dir });
    const thread = await rig.threads.create({
      projectId: project.id,
      profileId: "replay",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Ship Wave 3 PR",
      worktree: null,
    });

    const result = await rig.threads.gitOpenPullRequest({
      projectId: project.id,
      threadId: thread.id,
      draft: true,
    });
    expect(result).toEqual({ url: "https://github.com/org/repo/pull/42" });
    expect(captured).toEqual({
      cwd: repo.dir,
      title: "Ship Wave 3 PR",
      body: "",
      draft: true,
    });
  });
});
