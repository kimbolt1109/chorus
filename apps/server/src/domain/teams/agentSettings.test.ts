import { symlinkSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import {
  createTempDir,
  createWorkspaceForTests,
  createRepo,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

import {
  changedAgentSettings,
  ignoredAgentSettings,
  readAgentSettings,
  settingsChangedReason,
  settingsTouchedSince,
  touchedSettings,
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

describe("the agent settings that somebody touched", () => {
  afterEach(removeTempDirs);

  it("are the new and the rewritten ones, and not those that were there and stayed as they were", async () => {
    const repo = createRepo();
    repo.write(".gitignore", ".env\n.claude/settings.local.json\n");
    repo.write(".mcp.json", "{}\n");
    const base = repo.commit("settings");
    const git = createWorkspaceForTests();
    const read = () => readAgentSettings(git, repo.dir, base, { envFile: true });
    repo.write(".env", "A=1\n");
    repo.write(".claude/settings.local.json", "{}\n");
    const before = await read();
    expect([...before.keys()]).toEqual([".claude/settings.local.json", ".env"]);
    expect(touchedSettings(before, await read())).toEqual([]);

    repo.write(".env", "A=2\n");
    repo.remove(".claude/settings.local.json");
    repo.remove(".mcp.json");

    expect(touchedSettings(before, await read())).toEqual([".env", ".mcp.json"]);
  }, 60_000);

  it("include one that git ignores and somebody deleted, but none that is as committed again", async () => {
    const repo = createRepo();
    repo.write(".gitignore", ".env\n");
    repo.write(".mcp.json", "{}\n");
    const base = repo.commit("settings");
    const git = createWorkspaceForTests();
    repo.write(".env", "A=1\n");
    repo.write(".mcp.json", '{"port":1}\n');
    const before = await readAgentSettings(git, repo.dir, base, { envFile: true });
    const touched = (envFile: boolean) =>
      settingsTouchedSince(git, repo.dir, base, before, { envFile });
    expect(await touched(true)).toEqual([]);

    repo.remove(".env");
    repo.write(".mcp.json", "{}\n");

    expect(await touched(true)).toEqual([".env"]);
    expect(await touched(false)).toEqual([]);
  }, 60_000);

  it("include a link to a folder when somebody wrote in that folder", async () => {
    const [folder, target] = [repoAt(createTempDir()), repoAt(createTempDir())];
    target.write("agents/one.md", "one\n");
    symlinkSync(target.dir, join(folder.dir, ".claude"), "junction");
    symlinkSync(target.dir, join(target.dir, "itself"), "junction");
    const git = { changedOnDisk: async () => [".claude"] } as unknown as WorkspaceGit;
    const read = () => readAgentSettings(git, folder.dir, "base");
    const before = await read();
    target.write("scheduled_tasks.lock", "what a CLI writes while it works\n");
    expect(touchedSettings(before, await read())).toEqual([]);

    target.write("agents/one.md", "another\n");
    expect(touchedSettings(before, await read())).toEqual([".claude"]);
  });

  it("include one that cannot be read, since nobody can say that it stayed as it was", async () => {
    const folder = repoAt(createTempDir());
    folder.write("opencode.json/inner.txt", "a folder by that name\n");
    const git = { changedOnDisk: async () => ["opencode.json"] } as unknown as WorkspaceGit;

    const [before, after] = [
      await readAgentSettings(git, folder.dir, "base"),
      await readAgentSettings(git, folder.dir, "base"),
    ];

    expect(touchedSettings(before, after)).toEqual(["opencode.json"]);
  });
});
