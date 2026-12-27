import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import {
  changedAgentSettings,
  ignoredAgentSettings,
  settingsChangedReason,
} from "./agentSettings.js";

describe("agent settings", () => {
  it("asks git about the settings files each CLI loads, and leaves out what a CLI writes", async () => {
    const changedOnDisk = vi.fn(async () => []);
    await changedAgentSettings({ changedOnDisk } as unknown as WorkspaceGit, "/task", "base");

    expect(changedOnDisk).toHaveBeenCalledWith(
      "/task",
      "base",
      expect.arrayContaining([".claude", ".mcp.json", ".codex", "opencode.json"]),
      expect.arrayContaining([".claude/worktrees", ".claude/*.lock"]),
    );
  });

  it("covers the folders whose agent files override a read-only reviewer", async () => {
    const changedOnDisk = vi.fn(async () => []);
    await changedAgentSettings({ changedOnDisk } as unknown as WorkspaceGit, "/task", "base");

    expect(changedOnDisk).toHaveBeenCalledWith(
      "/task",
      "base",
      expect.arrayContaining([
        ".opencode/agent",
        ".opencode/agents",
        ".opencode/mode",
        ".opencode/modes",
      ]),
      expect.any(Array),
    );
  });

  it.each([
    ["compares", true],
    ["leaves alone", false],
  ])("%s the env file depending on whether the agent loads it", async (_verb, envFile) => {
    const changedOnDisk = vi.fn<WorkspaceGit["changedOnDisk"]>(async () => []);
    await changedAgentSettings({ changedOnDisk } as unknown as WorkspaceGit, "/task", "base", {
      envFile,
    });

    expect(changedOnDisk.mock.calls[0]?.[2].includes(".env")).toBe(envFile);
  });

  it("asks for the ones git ignores against the files as they are, whoever loads the .env", async () => {
    const changedOnDisk = vi.fn<WorkspaceGit["changedOnDisk"]>(async () => [".env"]);
    const git = { changedOnDisk } as unknown as WorkspaceGit;

    expect(await ignoredAgentSettings(git, "/task", "tree-now")).toEqual([".env"]);
    expect(changedOnDisk.mock.calls[0]?.[1]).toBe("tree-now");
    expect(changedOnDisk.mock.calls[0]?.[2]).toContain(".env");
  });

  it("names at most five changed files and counts the rest", () => {
    const files = Array.from({ length: 7 }, (_, index) => `.claude/${index}.json`);

    expect(settingsChangedReason(files)).toContain(".claude/4.json and 2 more");
    expect(settingsChangedReason(files)).not.toContain(".claude/5.json");
  });
});
