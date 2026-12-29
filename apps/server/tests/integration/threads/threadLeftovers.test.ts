import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Thread } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import {
  createNestedRepo,
  createRepo,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

vi.setConfig({ testTimeout: 60_000 });

describe("what a deleted thread leaves behind", () => {
  let rig: ThreadTestRig;
  let repo: TempRepo;
  let projectId: string;

  beforeEach(async () => {
    rig = createThreadTestRig();
    repo = createRepo();
    projectId = (await rig.projects.addProject({ path: repo.dir })).id;
  });
  afterEach(async () => {
    await rig.close();
    removeTempDirs();
  });

  function createThread(worktree: { branch?: string } | null): Promise<Thread> {
    return rig.threads.create({
      projectId,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      worktree,
    });
  }

  async function threadWithTurn(worktree: { branch?: string } | null = {}): Promise<Thread> {
    const thread = await createThread(worktree);
    await runTurn(thread.id);
    return thread;
  }

  async function runTurn(threadId: string): Promise<string> {
    const { runId } = await rig.threads.send({
      threadId,
      text: "hello",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => rig.store.getRun(runId)?.endedAt != null, 20_000);
    expect(rig.store.getRun(runId)?.checkpointRef).toBe(`${threadId}/${runId}`);
    return runId;
  }

  function checkpoints(of: TempRepo = repo): string[] {
    const listed = of.git("for-each-ref", "--format=%(refname)", "refs/chorus/checkpoints");
    return listed.split("\n").filter(Boolean);
  }

  function pathOf(thread: Thread): string {
    if (thread.worktree === null) throw new Error("the thread has no worktree");
    return thread.worktree.path;
  }

  it("deletes its checkpoints and its clean worktree, and keeps its branch and other threads", async () => {
    const [gone, stays] = [await threadWithTurn(), await threadWithTurn()];
    const own = repoAt(pathOf(gone));
    own.write("work.txt", "committed\n");
    const commit = own.commit("work");

    expect(await rig.threads.delete({ threadId: gone.id })).toEqual({ ok: true });

    expect(existsSync(pathOf(gone))).toBe(false);
    expect(repo.git("worktree", "list")).not.toContain(gone.id);
    expect(repo.git("rev-parse", gone.worktree?.branch ?? "")).toBe(commit);
    expect(checkpoints().every((ref) => ref.includes(`/${stays.id}/`))).toBe(true);
    expect(checkpoints()).toHaveLength(1);
    expect(existsSync(pathOf(stays))).toBe(true);
  });

  it("answers before the files of its worktree are deleted, and finishes that afterwards", async () => {
    const thread = await threadWithTurn();
    const own = repoAt(pathOf(thread));
    own.write(".gitignore", "node_modules/\n");
    own.commit("ignore");
    for (let index = 0; index < 100; index += 1) own.write(`node_modules/${index}/a.js`, "1\n");
    const moved = join(rig.worktreesDir, ".deleted");

    expect(await rig.threads.delete({ threadId: thread.id })).toEqual({ ok: true });
    expect(existsSync(pathOf(thread))).toBe(false);
    expect(readdirSync(moved)).toHaveLength(1);
    await rig.waitFor(() => readdirSync(moved).length === 0, 20_000);
  });

  it("finishes at startup what an earlier server was still deleting", async () => {
    const left = join(rig.worktreesDir, ".deleted", "left");
    mkdirSync(join(left, "node_modules"), { recursive: true });
    rig.threads.recoverOnStartup();
    await rig.waitFor(() => !existsSync(left));
  });

  it.each([
    ["a new file", (own: TempRepo) => own.write("new.txt", "1\n")],
    ["an edited file", (own: TempRepo) => own.write("README.md", "edited\n")],
    ["a staged file", (own: TempRepo) => (own.write("new.txt", "1\n"), own.git("add", "-A"))],
    [
      "an edit that a flag hides from git status",
      (own: TempRepo) => {
        own.git("update-index", "--assume-unchanged", "README.md");
        own.write("README.md", "hidden\n");
      },
    ],
  ])("keeps and names a worktree with %s", async (_, change) => {
    const thread = await threadWithTurn();
    change(repoAt(pathOf(thread)));
    const before = readdirSync(pathOf(thread));

    expect(await rig.threads.delete({ threadId: thread.id })).toEqual({
      ok: true,
      keptWorktree: {
        path: pathOf(thread),
        reason: "It has changes that are not committed.",
      },
    });
    expect(readdirSync(pathOf(thread))).toEqual(before);
    expect(checkpoints()).toEqual([]);
  });

  it.each(["normal", "no"])(
    "keeps a worktree that holds another repository when git's showUntrackedFiles is %s",
    async (setting) => {
      repo.git("config", "status.showUntrackedFiles", setting);
      const thread = await threadWithTurn();
      const nested = createNestedRepo(repoAt(pathOf(thread)), "tool");

      expect(await rig.threads.delete({ threadId: thread.id })).toEqual({
        ok: true,
        keptWorktree: {
          path: pathOf(thread),
          reason: "It has changes that are not committed.",
        },
      });
      expect(nested.git("log", "--format=%s")).toBe("nested initial");
    },
  );

  it("keeps a worktree whose commits are on no branch, and one that is locked", async () => {
    const [detached, locked] = [await threadWithTurn(), await threadWithTurn()];
    const own = repoAt(pathOf(detached));
    own.git("checkout", "--quiet", "--detach");
    own.write("work.txt", "1\n");
    own.commit("on no branch");
    repo.git("worktree", "lock", pathOf(locked));

    const results = [
      await rig.threads.delete({ threadId: detached.id }),
      await rig.threads.delete({ threadId: locked.id }),
    ];
    expect(results.map(({ keptWorktree }) => keptWorktree)).toEqual([
      { path: pathOf(detached), reason: "It is on no branch, so its commits could be lost." },
      { path: pathOf(locked), reason: "Git could not remove it." },
    ]);
    expect(existsSync(join(pathOf(detached), "work.txt"))).toBe(true);
    expect(existsSync(join(pathOf(locked), "README.md"))).toBe(true);
  });

  it("leaves a worktree that a fork still uses to the last of the two", async () => {
    const parent = await threadWithTurn();
    const fork = await rig.threads.fork({ threadId: parent.id });

    expect(await rig.threads.delete({ threadId: parent.id })).toEqual({ ok: true });
    expect(existsSync(pathOf(parent))).toBe(true);
    expect(await rig.threads.delete({ threadId: fork.id })).toEqual({ ok: true });
    expect(existsSync(pathOf(parent))).toBe(false);
  });

  it.each([
    ["the worktree itself", ""],
    ["a folder in it", "packages/app"],
  ])("keeps a worktree when %s is a project of its own", async (_, folder) => {
    const thread = await threadWithTurn();
    const own = repoAt(pathOf(thread));
    own.write("packages/app/index.ts", "1\n");
    own.commit("app");
    const opened = await rig.projects.addProject({
      path: join(pathOf(thread), folder),
      name: "Opened here",
    });

    expect(await rig.threads.delete({ threadId: thread.id })).toEqual({
      ok: true,
      keptWorktree: { path: pathOf(thread), reason: 'The project "Opened here" uses it.' },
    });
    expect(existsSync(opened.path)).toBe(true);
  });

  it("never removes a folder that is not the thread's own", async () => {
    const thread = rig.threads.createTeamThread({
      projectId,
      profileId: "claude",
      model: { model: "replay-fast" },
      mode: "full",
      title: "Worker",
      worktree: { path: join(rig.worktreesDir, "team-1", "task"), branch: "task", baseRef: "main" },
      team: { runId: "1", taskId: "task", role: "worker" },
    });
    repo.git("worktree", "add", "--quiet", "-b", "task", pathOf(thread));

    expect(await rig.threads.delete({ threadId: thread.id })).toEqual({ ok: true });
    expect(existsSync(pathOf(thread))).toBe(true);
  });

  it.each([
    ["first turn", false],
    ["first turn in another project", true],
  ])("deletes the checkpoint that is being written when its %s starts", async (_, moved) => {
    await rig.close();
    const git = createWorkspaceForTests();
    const written: Promise<string>[] = [];
    const createCheckpoint: WorkspaceGit["createCheckpoint"] = (...args) => {
      const commit = git.createCheckpoint(...args);
      written.push(commit);
      return commit;
    };
    rig = createThreadTestRig({ git: { ...git, createCheckpoint } });
    projectId = (await rig.projects.addProject({ path: repo.dir })).id;
    const other = createRepo();
    const target = await rig.projects.addProject({ path: other.dir });
    const thread = moved ? await threadWithTurn(null) : await createThread(null);
    if (moved) await rig.threads.move({ threadId: thread.id, targetProjectId: target.id });
    const earlier = written.length;
    await rig.threads.send({
      threadId: thread.id,
      text: "hello",
      attachments: [],
      delivery: "queue",
    });
    await rig.waitFor(() => written.length > earlier);

    expect(await rig.threads.delete({ threadId: thread.id })).toEqual({ ok: true });
    await written.at(-1);
    expect([...checkpoints(), ...checkpoints(other)]).toEqual([]);
  });

  it("deletes the checkpoints that a moved thread left in its earlier project", async () => {
    const other = createRepo();
    const target = await rig.projects.addProject({ path: other.dir });
    const thread = await threadWithTurn();
    writeFileSync(join(repo.dir, "unrelated.txt"), "1\n");
    await rig.threads.move({
      threadId: thread.id,
      targetProjectId: target.id,
      keepWorktreeBranch: true,
    });
    expect(checkpoints()).toHaveLength(1);

    await rig.threads.delete({ threadId: thread.id });
    expect([...checkpoints(), ...checkpoints(other)]).toEqual([]);
  });

  it("does so too when copies from before a revert are among those in its new project", async () => {
    const other = createRepo();
    const target = await rig.projects.addProject({ path: other.dir });
    const { id: threadId } = await threadWithTurn(null);
    await rig.threads.move({ threadId, targetProjectId: target.id });
    const runId = await runTurn(threadId);
    await rig.threads.revert({ threadId, runId });
    expect([checkpoints().length, checkpoints(other).length]).toEqual([1, 2]);

    await rig.threads.delete({ threadId });
    expect([...checkpoints(), ...checkpoints(other)]).toEqual([]);
  });
});
