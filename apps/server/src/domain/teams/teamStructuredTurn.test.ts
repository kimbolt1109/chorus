import type { Thread } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aThread } from "@tests/support/entities.js";

import { executeAskAgentTurn } from "./teamStructuredTurn.js";

const worker = aThread({
  id: "worker-1",
  mode: "full",
  status: "running",
  worktree: { path: "/task", branch: "chorus/task", baseRef: "base" },
  team: { runId: "run-1", taskId: "task-1", role: "worker" },
});

const reviewer = aThread({
  id: "reviewer-1",
  mode: "plan",
  team: { runId: "run-1", taskId: "task-1", role: "reviewer" },
});

function ask(changed: string[]) {
  const threads = { createTeamThread: vi.fn(), runTeamTurn: vi.fn() };
  const changedOnDisk = vi.fn(async () => changed);
  const byId: Record<string, Thread> = { [worker.id]: worker, [reviewer.id]: reviewer };
  const reply = executeAskAgentTurn({
    runId: "run-1",
    request: {
      runId: "run-1",
      fromThreadId: reviewer.id,
      fromLabel: "Reviewer",
      targetThreadId: worker.id,
      question: "Why?",
      signal: new AbortController().signal,
    },
    store: { getThread: (id: string) => byId[id] ?? null } as never,
    persistence: { listTasks: () => [] } as never,
    threads: threads as never,
    pool: {} as never,
    git: { changedOnDisk } as unknown as WorkspaceGit,
    signal: new AbortController().signal,
  });
  return { reply, threads, changedOnDisk };
}

describe("a question to an agent in a task folder", () => {
  it("opens no agent there once its settings differ from the base commit", async () => {
    const { reply, threads, changedOnDisk } = ask([".claude/settings.local.json"]);

    await expect(reply).rejects.toThrow(/\.claude\/settings\.local\.json/);
    expect(changedOnDisk).toHaveBeenCalledWith(
      "/task",
      "base",
      expect.any(Array),
      expect.any(Array),
    );
    expect(threads.createTeamThread).not.toHaveBeenCalled();
    expect(threads.runTeamTurn).not.toHaveBeenCalled();
  });
});
