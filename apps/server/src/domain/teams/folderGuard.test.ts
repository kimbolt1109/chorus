import type { ProviderCapabilities, ProviderProfile } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamTurnOptions, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProviderEntry, aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";

import { FolderRefusedError, guardTaskFolders, isWorkerOpen, refusalOf } from "./folderGuard.js";

const FOLDER = { path: "C:/wt/alpha", branch: "chorus/task/alpha", baseRef: "base" };

interface Around {
  worktree?: typeof FOLDER;
  capabilities?: Partial<ProviderCapabilities>;
  kind?: ProviderProfile["kind"];
  /** Whether the worker's session is open. */
  isLive?: boolean;
}

function guarded({ worktree = FOLDER, capabilities, kind = "claude", isLive }: Around = {}) {
  const thread = aThread({ id: "worker-1", profileId: "claude-main", worktree });
  const entry = aProviderEntry("claude-main");
  const runTeamTurn = vi.fn<ThreadServicePort["runTeamTurn"]>(async () => ({
    runId: "turn-1",
    status: "completed",
    finalText: "",
    failure: null,
    tokens: null,
  }));
  const listActiveSessions = () =>
    isLive === true ? [{ id: "worker-1", label: "Worker", profileId: "claude-main" }] : [];
  const changedOnDisk = vi.fn<WorkspaceGit["changedOnDisk"]>(async () => []);
  const service = { runTeamTurn, listActiveSessions } as unknown as ThreadServicePort;
  const threads = guardTaskFolders(service, {
    folderSettings: folderSettingsFor({ changedOnDisk } as unknown as WorkspaceGit),
    store: { getThread: (id) => (id === thread.id ? thread : null) },
    providers: {
      getEntry: () => ({
        ...entry,
        profile: { ...entry.profile, kind },
        capabilities: { ...entry.capabilities, ...capabilities },
      }),
    } as unknown as ProviderRegistryPort,
  });
  const turn = (options?: TeamTurnOptions) =>
    threads.runTeamTurn("worker-1", { text: "go", attachments: [] }, options);
  return { turn, runTeamTurn, changedOnDisk };
}

describe("isWorkerOpen", () => {
  it("is so while an agent of that run has its CLI open, but for the conductor", () => {
    const seats = {
      conductor: { runId: "run-1", taskId: null, role: "conductor" },
      worker: { runId: "run-1", taskId: "alpha", role: "worker" },
      chat: null,
    } as const;
    const open: Array<keyof typeof seats> = ["conductor", "chat"];
    const deps = {
      threads: {
        listActiveSessions: () => open.map((id) => ({ id, label: id, profileId: "claude-main" })),
      },
      store: { getThread: (id: string) => aThread({ team: seats[id as keyof typeof seats] }) },
    };
    expect(isWorkerOpen(deps, "run-1")).toBe(false);

    open.push("worker");
    expect(isWorkerOpen(deps, "run-1")).toBe(true);
    expect(isWorkerOpen(deps, "run-2")).toBe(false);
  });
});

describe("guardTaskFolders", () => {
  it("looks at the folder before every turn, so a try after a failure is stopped as well", async () => {
    const { turn, runTeamTurn, changedOnDisk } = guarded();

    await turn();
    changedOnDisk.mockResolvedValue([".mcp.json"]);
    const again = turn();

    await expect(again).rejects.toBeInstanceOf(FolderRefusedError);
    await expect(again).rejects.toThrow(
      "Agent settings changed in the task folder (.mcp.json), and an agent opened there would load them, so no agent was started there.",
    );
    expect(runTeamTurn).toHaveBeenCalledTimes(1);
    expect(changedOnDisk.mock.calls[1]?.slice(0, 2)).toEqual([FOLDER.path, FOLDER.baseRef]);
  });

  it("asks for the .env when the agent's CLI loads it", async () => {
    const loading = guarded({ capabilities: { readsProjectEnvFile: true } });
    const other = guarded();
    await Promise.all([loading.turn(), other.turn()]);
    expect(loading.changedOnDisk.mock.calls[0]?.[2]).toContain(".env");
    expect(other.changedOnDisk.mock.calls[0]?.[2]).not.toContain(".env");
  });

  it("lets a worker answer again in the session that it has open, which loads nothing", async () => {
    const { turn, runTeamTurn, changedOnDisk } = guarded({ isLive: true });
    changedOnDisk.mockResolvedValue([".mcp.json"]);

    await turn({ isFollowUp: true });

    expect(runTeamTurn).toHaveBeenCalledTimes(1);
    expect(changedOnDisk).not.toHaveBeenCalled();
    // The session can still be lost before the message reaches it.
    await expect(runTeamTurn.mock.calls[0]?.[2]?.beforeOpen?.()).rejects.toBeInstanceOf(
      FolderRefusedError,
    );
  });

  it.each<[string, Around, TeamTurnOptions]>([
    ["whose session has closed since", { isLive: false }, { isFollowUp: true }],
    ["whose CLI starts for every message", { isLive: true, kind: "tui" }, { isFollowUp: true }],
    [
      "whose CLI forgets everything between turns",
      { isLive: true, capabilities: { forgetsBetweenTurns: true } },
      { isFollowUp: true },
    ],
    ["that is asked by a teammate", { isLive: true }, { withoutOwnerMessages: true }],
  ])("still looks before a worker answers %s", async (_which, around, options) => {
    const { turn, runTeamTurn, changedOnDisk } = guarded(around);
    changedOnDisk.mockResolvedValue([".mcp.json"]);

    await expect(turn(options)).rejects.toBeInstanceOf(FolderRefusedError);
    expect(runTeamTurn).not.toHaveBeenCalled();
  });

  it("starts an agent that has no folder of a task without a look", async () => {
    const { turn, runTeamTurn, changedOnDisk } = guarded({ worktree: null as never });
    await turn();
    expect(runTeamTurn).toHaveBeenCalledTimes(1);
    expect(changedOnDisk).not.toHaveBeenCalled();
  });
});

describe("refusalOf", () => {
  it("says what does not happen and what the owner can do", async () => {
    const settings = (files: string[]) => ({ changed: async () => files });
    expect(await refusalOf(settings([]), "run", FOLDER, false, "it stopped")).toBeNull();
    expect(
      await refusalOf(settings([".claude/settings.json"]), "run", FOLDER, false, "it stopped"),
    ).toMatch(
      /, so it stopped\. Read those files, then merge branch chorus\/task\/alpha yourself, or retry the task to start it over$/,
    );
  });
});
