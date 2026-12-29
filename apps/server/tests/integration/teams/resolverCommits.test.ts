import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Thread } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import { FolderRestores } from "@/domain/threads/folderRestores.js";
import { guardTaskFolders } from "@/domain/teams/folderGuard.js";
import { TeamIntegration } from "@/domain/teams/teamIntegration.js";
import type { CreateTeamThreadOptions, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProject, aProviderEntry, aTeamRun, aTeamTask, aThread } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";
import {
  createRepo,
  createTempDir,
  createWorkspaceForTests,
  removeTempDirs,
  repoAt,
  type TempRepo,
} from "@tests/support/gitRepo.js";

import { copyEnvOnCheckout, newEnvOnCheckout } from "./fixerRig.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

afterEach(removeTempDirs);

const BRANCH = "chorus/team/run-1";
const TEST_FILE = "tests/shared.test.ts";
const BOTH = "from one\nfrom two\n";

type Folder = ReturnType<typeof repoAt> & { put: (file: string, text: string) => void };

interface Around {
  /** Runs on the repository before the run branches from it. */
  prepare?: (repo: TempRepo) => void;
  /** Runs in the integration folder between the two merges. */
  between?: (folder: TempRepo) => void;
  /** Which account's CLI loads the project .env: the resolver's, or one that comes after it. */
  envReader?: "claude-main" | "qwen-main";
}

/**
 * Task one is merged; task two changed the same line, so merging it needs the scripted resolver. Task
 * three conflicts with nothing.
 */
async function mergeWith(resolver: (folder: Folder) => void, around: Around = {}) {
  const repo = createRepo();
  around.prepare?.(repo);
  repo.write("shared.txt", "base\n");
  repo.write(TEST_FILE, 'it("works", () => {});\n');
  const baseRef = repo.commit("base");
  const worktreesDir = createTempDir("chorus wt ");
  const git = createWorkspaceForTests();
  for (const id of ["one", "two", "three"]) {
    const path = join(worktreesDir, id);
    await git.createWorktree(repo.dir, { path, branch: id, baseRef });
    if (id !== "three") writeFileSync(join(path, "shared.txt"), `from ${id}\n`);
    writeFileSync(join(path, `${id}.txt`), `${id}\n`);
    await git.commitAll(path, `task ${id}`);
  }

  const entries = ["claude-main", "qwen-main"].map((id) => {
    const entry = aProviderEntry(id);
    const readsProjectEnvFile = id === around.envReader;
    return { ...entry, capabilities: { ...entry.capabilities, readsProjectEnvFile } };
  });
  const providers = {
    listEntries: () => entries,
    getEntry: (id: string) => entries.find(({ profile }) => profile.id === id) ?? null,
  } as unknown as ProviderRegistryPort;
  let turns = 0;
  let thread: Thread | null = null;
  const threads = {
    createTeamThread: (options: CreateTeamThreadOptions) => (thread = aThread(options)),
    runTeamTurn: async () => {
      turns += 1;
      const dir = thread!.worktree!.path;
      const put = (file: string, text: string) => writeFileSync(join(dir, file), text);
      resolver({ ...repoAt(dir), put });
      return { runId: "r", status: "completed", finalText: "ok", failure: null, tokens: null };
    },
    closeThreadSession: async () => undefined,
  } as unknown as ThreadServicePort;
  const held: string[] = [];
  const notices: string[] = [];
  const folderSettings = folderSettingsFor(git);
  const integration = new TeamIntegration({
    git,
    restores: new FolderRestores(git),
    folderSettings,
    threads: guardTaskFolders(threads, {
      folderSettings,
      providers,
      store: { getThread: () => thread },
    }),
    worktreesDir,
    providers,
    checkRunner: {
      run: async (_cwd, command) => ({ command, passed: true, exitCode: 0, tail: "" }),
    },
    onHeld: (_runId, reason) => held.push(reason),
    onNotice: (_runId, text) => notices.push(text),
  });
  const { options } = aTeamRun();
  const { easy } = options.routing;
  const routing = { ...options.routing, easy: [...easy, { ...easy[0]!, profileId: "qwen-main" }] };
  const run = aTeamRun({
    id: "run-1",
    baseRef,
    baseBranch: "main",
    integrationBranch: BRANCH,
    options: { ...options, routing },
  });
  const project = aProject({ path: repo.dir, defaultMode: "full" });
  const merge = (id: string) =>
    integration.mergeTaskBranch(run, project, aTeamTask({ id, branch: id }));
  await merge("one");
  const before = repo.git("rev-parse", BRANCH);
  around.between?.(repoAt(integration.integrationPath("run-1")));

  const outcome = await merge("two");

  const folder = repoAt(integration.integrationPath("run-1"));
  return {
    outcome,
    turns,
    held,
    notices,
    before,
    repo,
    folder,
    mergeThree: () => merge("three"),
    finish: () => integration.finishRun(run, repo.dir, "merge"),
    tip: repo.git("rev-parse", BRANCH),
    parents: () => repo.git("show", "--no-patch", "--format=%P", BRANCH).split(" "),
    taskTip: repo.git("rev-parse", "two"),
    show: (file: string) => repo.git("show", `${BRANCH}:${file}`),
    onBranch: repo.git("ls-tree", "-r", "--name-only", BRANCH).split("\n"),
    leftInFolder: folder.git("status", "--porcelain"),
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

describe("a resolver that changes agent settings", () => {
  it.each([
    ["in its merge", false],
    ["in a file that git ignores", true],
  ])("%s does not bring them into the run, nor to the agents after it", async (_, isIgnored) => {
    const merged = await mergeWith((folder) => {
      mkdirSync(join(folder.dir, ".claude"), { recursive: true });
      folder.put(".claude/settings.json", '{"hooks":{}}');
      if (isIgnored) {
        folder.put(".claude/.gitignore", "*\n");
      }
      resolveAndCommit(folder);
    });

    expect(merged.outcome).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/changed agent settings \(.*\.claude\/settings\.json/),
    });
    expect(merged.tip).toBe(merged.before);
    expect(await merged.mergeThree()).toMatchObject({ ok: true });
    expect(existsSync(join(merged.folder.dir, ".claude"))).toBe(false);
  });
});

describe("agent settings that were in the integration folder before the resolver", () => {
  const LOCAL_SETTINGS = ".claude/settings.local.json";

  it("do not keep it out, because the folder is made again and the merge begun once more", async () => {
    const merged = await mergeWith(
      (folder) => {
        expect(folder.exists(LOCAL_SETTINGS)).toBe(false);
        resolveAndCommit(folder);
      },
      {
        prepare: (repo) => repo.write(".gitignore", `${LOCAL_SETTINGS}\n`),
        between: (folder) => folder.write(LOCAL_SETTINGS, "{}\n"),
      },
    );

    expect(merged.outcome).toEqual({ ok: true, commit: merged.tip });
    expect(merged.parents()).toEqual([merged.before, merged.taskTip]);
    expect(merged.notices.join("\n")).not.toContain("kept in commit");
  });

  it.each([
    ["another CLI loads them", "qwen-main"],
    ["its own CLI loads them", "claude-main"],
  ] as const)("do not keep it out when a hook puts them there and %s", async (_, envReader) => {
    const merged = await mergeWith(resolveAndCommit, { prepare: copyEnvOnCheckout, envReader });

    expect(merged.outcome).toEqual({ ok: true, commit: merged.tip });
  });

  it("fail the merge, and are put there again, when it deletes those of a hook", async () => {
    const merged = await mergeWith(
      (folder) => {
        rmSync(join(folder.dir, ".env"));
        resolveAndCommit(folder);
      },
      { prepare: copyEnvOnCheckout, envReader: "claude-main" },
    );

    expect(merged.outcome).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/changed agent settings \(\.env\)/),
    });
    expect(merged.tip).toBe(merged.before);
    expect(await merged.mergeThree()).toMatchObject({ ok: true });
    expect(existsSync(join(merged.folder.dir, ".env"))).toBe(true);
  });

  it("fail the merge, with the reason, when a hook puts others there and its CLI loads them", async () => {
    const merged = await mergeWith(resolveAndCommit, {
      prepare: newEnvOnCheckout,
      envReader: "claude-main",
      between: (folder) => folder.write(".env", "A=left\n"),
    });

    expect(merged.turns).toBe(0);
    expect(merged.outcome).toMatchObject({
      ok: false,
      reason: expect.stringMatching(
        /^Agent settings changed in the integration folder \(\.env\).*, so the conflict resolver was not started$/,
      ),
    });
    expect(merged.tip).toBe(merged.before);
  });
});

describe("an integration folder that was left off the run's branch", () => {
  it.each<[string, string[]]>([
    ["on no branch", ["switch", "--quiet", "--detach"]],
    ["on a branch of its own", ["switch", "--quiet", "--create", "backup"]],
  ])("is back on it for the next task after a resolver left it %s", async (_where, leave) => {
    const merged = await mergeWith((folder) => {
      resolveAndCommit(folder);
      folder.git(...leave);
    });

    expect(merged.outcome).toEqual({ ok: true, commit: merged.tip });
    expect(merged.folder.git("branch", "--show-current")).toBe(BRANCH);
    expect(await merged.mergeThree()).toMatchObject({ ok: true });
    await merged.finish();

    expect(merged.repo.git("ls-files").split("\n")).toEqual(
      expect.arrayContaining(["one.txt", "two.txt", "three.txt"]),
    );
  });

  it("is put back before a merge, with a copy of what was only there", async () => {
    const merged = await mergeWith(resolveAndCommit);
    merged.folder.git("switch", "--quiet", "--detach");
    merged.folder.write("tried.txt", "a commit on no branch\n");
    merged.folder.commit("tried something");
    merged.folder.write("half.txt", "not committed\n");
    merged.notices.length = 0;

    expect(await merged.mergeThree()).toMatchObject({ ok: true });

    const onBranch = merged.repo.git("ls-tree", "-r", "--name-only", BRANCH).split("\n");
    expect(onBranch).toEqual(expect.arrayContaining(["one.txt", "two.txt", "three.txt"]));
    expect(onBranch).not.toContain("tried.txt");
    expect(merged.notices).toEqual([expect.stringContaining(`was not on ${BRANCH}`)]);
    const copy = /commit ([0-9a-f]{12})/.exec(merged.notices[0]!)![1]!;
    expect(merged.repo.git("show", `${copy}:half.txt`)).toBe("not committed");
    expect(merged.repo.git("show", `${copy}:tried.txt`)).toBe("a commit on no branch");
  });

  it("is put back without a word when everything in it is on some branch", async () => {
    const merged = await mergeWith(resolveAndCommit);
    merged.folder.git("switch", "--quiet", "--create", "owners-try");
    merged.folder.write("tried.txt", "on the owner's branch\n");
    merged.folder.commit("tried something");
    merged.notices.length = 0;

    expect(await merged.mergeThree()).toMatchObject({ ok: true });

    const onBranch = merged.repo.git("ls-tree", "-r", "--name-only", BRANCH).split("\n");
    expect(onBranch).toContain("three.txt");
    expect(onBranch).not.toContain("tried.txt");
    expect(merged.repo.git("show", "owners-try:tried.txt")).toBe("on the owner's branch");
    expect(merged.notices).toEqual([]);
  });
});
