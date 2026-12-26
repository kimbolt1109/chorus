import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Thread } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { TeamIntegration } from "@/domain/teams/teamIntegration.js";
import type { CreateTeamThreadOptions, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject, aProviderEntry, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
} from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

afterEach(removeTempDirs);

const BRANCH = "chorus/team/run-1";
const TEST_FILE = "tests/shared.test.ts";
const BOTH = "from one\nfrom two\n";

type Folder = ReturnType<typeof repoAt> & { put: (file: string, text: string) => void };

/** Task one is merged; task two changed the same line, so merging it needs the scripted resolver. */
async function mergeWith(resolver: (folder: Folder) => void) {
  const repo = createRepo();
  repo.write("shared.txt", "base\n");
  repo.write(TEST_FILE, 'it("works", () => {});\n');
  const baseRef = repo.commit("base");
  const worktreesDir = createTempDir("chorus wt ");
  const git = createWorkspaceForTests();
  for (const id of ["one", "two"]) {
    const path = join(worktreesDir, id);
    await git.createWorktree(repo.dir, { path, branch: id, baseRef });
    writeFileSync(join(path, "shared.txt"), `from ${id}\n`);
    writeFileSync(join(path, `${id}.txt`), `${id}\n`);
    await git.commitAll(path, `task ${id}`);
  }

  const entry = aProviderEntry("claude-main");
  let thread: Thread | null = null;
  const threads = {
    createTeamThread: (options: CreateTeamThreadOptions) => (thread = aThread(options)),
    runTeamTurn: async () => {
      const dir = thread!.worktree!.path;
      const put = (file: string, text: string) => writeFileSync(join(dir, file), text);
      resolver({ ...repoAt(dir), put });
      return { runId: "r", status: "completed", finalText: "ok", failure: null, tokens: null };
    },
    closeThreadSession: async () => undefined,
  } as unknown as ThreadServicePort;
  const held: string[] = [];
  const integration = new TeamIntegration({
    git,
    threads,
    worktreesDir,
    providers: {
      listEntries: () => [entry],
      getEntry: () => entry,
    } as unknown as ProviderRegistryPort,
    checkRunner: {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "" }),
    },
    onHeld: (_runId, reason) => held.push(reason),
  });
  const run = aTeamRun({ id: "run-1", baseRef, baseBranch: "main", integrationBranch: BRANCH });
  const project = aProject({ path: repo.dir, defaultMode: "full" });
  const merge = (id: string) =>
    integration.mergeTaskBranch(run, project, aTeamTask({ id, branch: id }));
  await merge("one");
  const before = repo.git("rev-parse", BRANCH);

  const outcome = await merge("two");

  return {
    outcome,
    held,
    before,
    tip: repo.git("rev-parse", BRANCH),
    parents: () => repo.git("show", "--no-patch", "--format=%P", BRANCH).split(" "),
    taskTip: repo.git("rev-parse", "two"),
    show: (file: string) => repo.git("show", `${BRANCH}:${file}`),
    onBranch: repo.git("ls-tree", "-r", "--name-only", BRANCH).split("\n"),
    leftInFolder: repoAt(integration.integrationPath("run-1")).git("status", "--porcelain"),
  };
}

function resolveAndCommit(folder: Folder): void {
  folder.put("shared.txt", BOTH);
  folder.git("add", "--all");
  folder.git("commit", "--quiet", "--no-edit");
}

describe("a resolver that commits the merge itself", () => {
  it("has its commit accepted when it holds both sides", async () => {
    const merged = await mergeWith(resolveAndCommit);

    expect(merged.outcome).toEqual({ ok: true, commit: merged.tip });
    expect(merged.parents()).toEqual([merged.before, merged.taskTip]);
    expect(`${merged.show("shared.txt")}\n`).toBe(BOTH);
    expect(merged.onBranch).toEqual(expect.arrayContaining(["one.txt", "two.txt"]));
  });

  it("has what it left uncommitted after that committed as well", async () => {
    const merged = await mergeWith((folder) => {
      resolveAndCommit(folder);
      folder.put("note.txt", "left\n");
    });

    expect(merged.outcome).toEqual({ ok: true, commit: merged.tip });
    expect(merged.onBranch).toContain("note.txt");
    expect(merged.leftInFolder).toBe("");
  });

  it("still waits for the owner when the commit weakens a test", async () => {
    const merged = await mergeWith((folder) => {
      rmSync(join(folder.dir, TEST_FILE));
      resolveAndCommit(folder);
    });

    expect(merged.outcome).toMatchObject({
      ok: true,
      held: expect.stringContaining(TEST_FILE),
    });
    expect(merged.held).toHaveLength(1);
  });
});

describe("a resolver that leaves the task out of the integration branch", () => {
  it.each<[string, (folder: Folder) => void]>([
    ["aborts the merge", (folder) => folder.git("merge", "--abort")],
    [
      "aborts the merge and writes the result by hand",
      (folder) => {
        folder.git("merge", "--abort");
        folder.put("shared.txt", BOTH);
      },
    ],
    [
      "drops what was merged before",
      (folder) => {
        folder.git("merge", "--abort");
        folder.git("reset", "--quiet", "--hard", "two");
      },
    ],
    [
      "commits the merge beside the branch",
      (folder) => {
        folder.git("merge", "--abort");
        folder.git("switch", "--quiet", "--detach");
        try {
          folder.git("merge", "two");
        } catch {
          resolveAndCommit(folder);
        }
      },
    ],
  ])("fails when it %s", async (_what, resolver) => {
    const merged = await mergeWith(resolver);

    expect(merged.outcome).toMatchObject({ ok: false, conflicts: ["shared.txt"] });
    expect(merged.tip).toBe(merged.before);
    expect(merged.onBranch).toContain("one.txt");
    expect(merged.onBranch).not.toContain("two.txt");
    expect(merged.leftInFolder).toBe("");
  });
});
