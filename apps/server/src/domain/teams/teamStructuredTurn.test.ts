import type { PermissionMode, Thread } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";

import { TeamSessionPool } from "./teamSessionPool.js";
import { executeAskAgentTurn } from "./teamStructuredTurn.js";

/** What each agent's CLI enforces itself. */
const CLIS: Record<string, { permissionModes: PermissionMode[]; readsProjectEnvFile?: boolean }> = {
  "claude-main": { permissionModes: ["plan", "ask", "edits", "auto", "full"] },
  "agy-main": { permissionModes: ["ask", "edits", "auto", "full"] },
  "hermes-main": { permissionModes: ["auto"] },
  "qwen-main": { permissionModes: ["plan", "ask", "auto"], readsProjectEnvFile: true },
};
const pool = new TeamSessionPool({
  providers: {
    getEntry: (id: string) => (CLIS[id] === undefined ? null : { capabilities: CLIS[id] }),
  },
} as never);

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

function ask(changed: string[], target: Thread = worker, asker: Thread = reviewer) {
  const threads = {
    createTeamThread: vi.fn(() => aThread({ id: "helper-1" })),
    runTeamTurn: vi.fn(async () => ({ status: "completed", finalText: "because", failure: null })),
    closeThreadSession: vi.fn(async () => undefined),
  };
  const changedOnDisk = vi.fn<WorkspaceGit["changedOnDisk"]>(async () => changed);
  const byId: Record<string, Thread> = { [target.id]: target, [asker.id]: asker };
  const reply = executeAskAgentTurn({
    runId: "run-1",
    request: {
      runId: "run-1",
      fromThreadId: asker.id,
      fromLabel: "Reviewer",
      targetThreadId: target.id,
      question: "Why?",
      signal: new AbortController().signal,
    },
    store: { getThread: (id: string) => byId[id] ?? null } as never,
    persistence: { listTasks: () => [], getRun: () => ({ goal: "Never touch billing." }) } as never,
    threads: threads as never,
    pool,
    folderSettings: folderSettingsFor({ changedOnDisk } as unknown as WorkspaceGit),
    signal: new AbortController().signal,
  });
  return { reply, threads, changedOnDisk };
}

describe("a question to an agent in a task folder", () => {
  it("opens no agent there once its settings differ from the base commit", async () => {
    const { reply, threads, changedOnDisk } = ask([".claude/settings.local.json"]);

    await expect(reply).rejects.toThrow(
      /\.claude\/settings\.local\.json.*, so it cannot be asked$/,
    );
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

describe("a question to an agent whose CLI has no read-only mode", () => {
  const inFolder = { path: "/task", branch: "chorus/task", baseRef: "base" };
  const teammate = (id: string, profileId: string, mode: PermissionMode): Thread =>
    aThread({
      id,
      profileId,
      mode,
      status: "idle",
      worktree: inFolder,
      team: { runId: "run-1", taskId: "task-1", role: "worker" },
    });
  const conductor = aThread({
    id: "conductor-1",
    profileId: "claude-main",
    model: { model: "opus" },
    mode: "plan",
    team: { runId: "run-1", taskId: null, role: "conductor" },
  });

  it("is answered by the asker's CLI, in the target's folder and in Plan mode", async () => {
    const { reply, threads } = ask([], teammate("agy-1", "agy-main", "edits"), conductor);

    await expect(reply).resolves.toBe("because");
    expect(threads.createTeamThread).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: "claude-main",
        model: { model: "opus" },
        mode: "plan",
        worktree: inFolder,
      }),
    );
  });

  it("is answered by the target's CLI in ask mode when the asker may approve", async () => {
    const asker = teammate("asker-1", "claude-main", "ask");
    const { reply, threads } = ask([], teammate("agy-1", "agy-main", "full"), asker);

    await expect(reply).resolves.toBe("because");
    expect(threads.createTeamThread).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "agy-main", mode: "ask" }),
    );
  });

  it("is refused without opening a thread when neither CLI can answer read-only", async () => {
    const busy = { ...teammate("hermes-1", "hermes-main", "auto"), status: "running" as const };
    const { reply, threads } = ask([], busy, teammate("hermes-2", "hermes-main", "auto"));

    await expect(reply).rejects.toThrow(/read-only/);
    expect(threads.createTeamThread).not.toHaveBeenCalled();
  });

  it("is told the run's goal when it opens", async () => {
    const busy = { ...teammate("qwen-1", "qwen-main", "auto"), status: "running" as const };
    const { reply, threads } = ask([], busy, conductor);

    await reply;

    expect(threads.runTeamTurn).toHaveBeenCalledWith(
      "helper-1",
      expect.objectContaining({ text: expect.stringContaining("Never touch billing.") }),
      expect.anything(),
    );
  });

  it("compares the env file before an agent that loads it opens there", async () => {
    const busy = { ...teammate("qwen-1", "qwen-main", "auto"), status: "running" as const };
    const { reply, changedOnDisk } = ask([], busy, conductor);

    await reply;
    expect(changedOnDisk.mock.calls[0]?.[2]).toContain(".env");
  });
});
