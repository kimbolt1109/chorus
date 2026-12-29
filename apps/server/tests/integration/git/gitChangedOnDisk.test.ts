import { afterEach, describe, expect, it, vi } from "vitest";

import { createRepo, createWorkspaceForTests, removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const git = createWorkspaceForTests();

afterEach(removeTempDirs);

const PATHS = [".claude", ".mcp.json"];
const EXCEPT = [".claude/worktrees", ".claude/*.lock"];

describe("changedOnDisk", () => {
  function repoWithSettings() {
    const repo = createRepo();
    repo.write(".gitignore", ".claude/settings.local.json\n");
    repo.write(".claude/settings.json", "{}\r\n");
    repo.commit("settings");
    return { repo, base: repo.git("rev-parse", "HEAD") };
  }

  it("is silent when the named paths match the commit", async () => {
    const { repo, base } = repoWithSettings();
    repo.write("src/app.ts", "changed, but not a settings path\n");

    expect(await git.changedOnDisk(repo.dir, base, PATHS, EXCEPT)).toEqual([]);
  });

  it("reports edited, ignored and new files under the paths, whatever their letter case", async () => {
    const { repo, base } = repoWithSettings();
    repo.write(".claude/settings.json", '{"env":{}}\n');
    repo.write(".claude/settings.local.json", "{}\n");
    repo.write(".MCP.json", "{}\n");

    expect(await git.changedOnDisk(repo.dir, base, PATHS, EXCEPT)).toEqual([
      ".MCP.json",
      ".claude/settings.json",
      ".claude/settings.local.json",
    ]);
  });

  it("reports committed changes and deletions, and leaves out the excepted paths", async () => {
    const { repo, base } = repoWithSettings();
    repo.write(".claude/hooks/run.sh", "echo\n");
    repo.commit("add a hook");
    repo.write(".claude/scheduled_tasks.lock", "1");
    repo.write(".claude/worktrees/other/file.txt", "x");
    repo.git("rm", "--quiet", ".claude/settings.json");

    expect(await git.changedOnDisk(repo.dir, base, PATHS, EXCEPT)).toEqual([
      ".claude/hooks/run.sh",
      ".claude/settings.json",
    ]);
  });
});
