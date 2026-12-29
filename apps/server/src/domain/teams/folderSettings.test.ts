import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TeamRunSchema, type TeamRun } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aTeamRun } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
} from "@tests/support/gitRepo.js";

import { FolderSettings } from "./folderSettings.js";

vi.setConfig({ testTimeout: 60_000 });

afterEach(removeTempDirs);

const LOCAL = ".claude/settings.local.json";

/** A run whose folders get what `given` says as soon as they are made. */
function project() {
  const repo = createRepo();
  repo.write(".gitignore", `.env\nopencode.json\n${LOCAL}\n`);
  repo.write(".mcp.json", "{}\n");
  const baseRef = repo.commit("settings");
  const git = createWorkspaceForTests();
  const parent = createTempDir("chorus wt ");
  let run: TeamRun = aTeamRun({ id: "run-1", baseRef });
  const updateRun = vi.fn((_id: string, mutate: (run: TeamRun) => TeamRun) => (run = mutate(run)));
  const atWork = new Set<string>();
  const settings = () =>
    new FolderSettings(git, { getRun: () => run, updateRun }, (runId) => atWork.has(runId));
  const make = async (
    name: string,
    given: Record<string, string>,
    from = baseRef,
    meanwhile?: () => void,
  ) => {
    const path = join(parent, name);
    await settings().noteFresh(run, async () => {
      await git.createWorktree(repo.dir, { path, branch: `task/${name}`, baseRef: from });
      for (const [file, text] of Object.entries(given)) writeFileSync(join(path, file), text);
      meanwhile?.();
      return { path, baseRef: from };
    });
    const changed = (envFile = true) =>
      settings().changed("run-1", { path, baseRef: from }, envFile);
    return {
      path,
      changed,
      write: (file: string, text: string) => writeFileSync(join(path, file), text),
    };
  };
  /** A commit of an agent's, for a folder to start from. */
  const work = () => {
    repo.write("work.txt", "by an agent\n");
    return repo.commit("work");
  };
  return { repo, git, make, work, settings, updateRun, atWork, run: () => run };
}

describe("agent settings a folder of a run is given", () => {
  it("are the project's on the commit the run started from, until somebody writes there", async () => {
    const { make } = project();
    const one = await make("one", { ".env": "A=1\n" });
    expect(await one.changed()).toEqual([]);

    one.write(".env", "A=2\n");
    one.write(".mcp.json", '{"servers":1}\n');
    expect(await one.changed()).toEqual([".env", ".mcp.json"]);

    one.write(".env", "A=1\n");
    one.write(".mcp.json", "{}\n");
    expect(await one.changed()).toEqual([]);

    rmSync(join(one.path, ".env"));
    expect(await one.changed()).toEqual([".env"]);
    // An agent whose CLI does not load the file does not miss it.
    expect(await one.changed(false)).toEqual([]);
  });

  it("count on an agent's work only when a folder of the run already got the same", async () => {
    const { make, work } = project();
    await make("one", { ".env": "A=1\n" });
    const from = work();

    expect(await (await make("same", { ".env": "A=1\n" }, from)).changed()).toEqual([]);
    expect(await (await make("other", { ".env": "A=2\n" }, from)).changed()).toEqual([".env"]);
    // Nor is what such a folder had good for the next one.
    expect(await (await make("third", { ".env": "A=2\n" }, from)).changed()).toEqual([".env"]);
  });

  it("are not all the project's when an agent of the run was at work meanwhile", async () => {
    const { make, atWork } = project();
    await make("integration", { ".env": "A=1\n" });
    const given = { ".env": "A=1\n", "opencode.json": "{}\n" };

    atWork.add("run-1");
    expect(await (await make("same", { ".env": "A=1\n" })).changed()).toEqual([]);
    expect(await (await make("during", given)).changed()).toEqual(["opencode.json"]);
    const ended = await make("ended", given, undefined, () => atWork.clear());
    expect(await ended.changed()).toEqual(["opencode.json"]);
    const begun = await make("begun", given, undefined, () => atWork.add("run-1"));
    expect(await begun.changed()).toEqual(["opencode.json"]);

    atWork.clear();
    atWork.add("run-2");
    expect(await (await make("after", given)).changed()).toEqual([]);
  });

  it("leave out what a commit takes up, since no such work can be merged", async () => {
    const { make, run } = project();
    const one = await make("one", {
      ".env": "A=1\n",
      ".mcp.json": '{"port":1}\n',
      "opencode.jsonc": "{}\n",
    });

    expect(await one.changed()).toEqual([".mcp.json", "opencode.jsonc"]);
    expect(run().givenSettings?.map(({ files }) => Object.keys(files))).toEqual([[".env"]]);
  });

  it("are not looked for in a folder that was there already", async () => {
    const { settings, run, updateRun } = project();

    expect(await settings().noteFresh(run(), async () => null)).toBeNull();

    expect(updateRun).not.toHaveBeenCalled();
  });

  it("are read again when the folder is made again", async () => {
    const { repo, make, run } = project();
    const one = await make("one", { ".env": "A=1\n" });
    repo.git("worktree", "remove", "--force", one.path);
    repo.git("branch", "-D", "task/one");

    const again = await make("one", {});

    expect(await again.changed()).toEqual([]);
    expect(run().givenSettings).toEqual([{ folders: [], files: { ".env": expect.any(String) } }]);
  });

  it("are kept on the run by path and digest, once for all folders that got the same", async () => {
    const { make, run, updateRun } = project();
    await make("none", {});
    expect(updateRun).not.toHaveBeenCalled();
    await make("one", { ".env": "SECRET=xyzzy\n" });
    await make("two", { ".env": "SECRET=xyzzy\n" });

    expect(run().givenSettings).toEqual([
      { folders: ["one", "two"], files: { ".env": expect.stringMatching(/^[0-9a-f]{64}$/) } },
    ]);
    expect(JSON.stringify(run())).not.toContain("xyzzy");
    expect(TeamRunSchema.parse(JSON.parse(JSON.stringify(run())))).toEqual(run());
  });

  it("are all somebody's in a run that was stored without a record", async () => {
    const { make, settings, run, git } = project();
    const one = await make("one", { ".env": "A=1\n" });
    const stored = { ...run(), givenSettings: undefined };
    const runs = { getRun: () => stored, updateRun: () => null };
    const older = new FolderSettings(git, runs, () => false);

    expect(
      await older.changed("run-1", { path: one.path, baseRef: stored.baseRef! }, true),
    ).toEqual([".env"]);
    expect(settings().given("run-1", one.path).size).toBe(1);
    expect(readFileSync(join(one.path, ".env"), "utf8")).toBe("A=1\n");
  });
});
