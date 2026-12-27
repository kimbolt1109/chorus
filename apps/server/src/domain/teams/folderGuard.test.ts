import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProviderEntry, aThread } from "@tests/support/entities.js";

import { FolderRefusedError, guardTaskFolders, refusalOf } from "./folderGuard.js";

const FOLDER = { path: "C:/wt/alpha", branch: "chorus/task/alpha", baseRef: "base" };

function guarded({ worktree = FOLDER, readsProjectEnvFile = false } = {}) {
  const thread = aThread({ id: "worker-1", profileId: "claude-main", worktree });
  const entry = aProviderEntry("claude-main");
  const runTeamTurn = vi.fn(async () => ({ status: "completed" }));
  const changedOnDisk = vi.fn<WorkspaceGit["changedOnDisk"]>(async () => []);
  const threads = guardTaskFolders({ runTeamTurn } as unknown as ThreadServicePort, {
    git: { changedOnDisk } as unknown as WorkspaceGit,
    store: { getThread: (id) => (id === thread.id ? thread : null) },
    providers: {
      getEntry: () => ({
        ...entry,
        capabilities: { ...entry.capabilities, readsProjectEnvFile },
      }),
    } as unknown as ProviderRegistryPort,
  });
  const turn = () => threads.runTeamTurn("worker-1", { text: "go", attachments: [] });
  return { turn, runTeamTurn, changedOnDisk };
}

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
    const loading = guarded({ readsProjectEnvFile: true });
    const other = guarded();
    await Promise.all([loading.turn(), other.turn()]);
    expect(loading.changedOnDisk.mock.calls[0]?.[2]).toContain(".env");
    expect(other.changedOnDisk.mock.calls[0]?.[2]).not.toContain(".env");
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
    const git = (files: string[]) =>
      ({ changedOnDisk: async () => files }) as unknown as WorkspaceGit;
    expect(await refusalOf(git([]), FOLDER, false, "it stopped")).toBeNull();
    expect(await refusalOf(git([".claude/settings.json"]), FOLDER, false, "it stopped")).toMatch(
      /, so it stopped\. Read those files, then merge branch chorus\/task\/alpha yourself, or retry the task to start it over$/,
    );
  });
});
