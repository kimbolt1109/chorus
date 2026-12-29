import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { getLogger } from "@/lib/logger.js";

import { IntegrationCheck } from "./integrationCheck.js";
import type { CheckCommandRunner } from "./teamPorts.js";

/** Just enough git for the check and the restore around it; `tree` is what the folder holds. */
function fakeGit() {
  const state = { tree: "tree-1" };
  const git = {
    snapshot: async () => state.tree,
    createCheckpoint: async () => "checkpoint",
    changedOnDisk: async () => [],
    restoreCheckpoint: async () => ({ left: [], unlinked: [] }),
    deleteCheckpoints: async () => [],
    diff: async () => ({ baseRef: null, files: [] }),
  } as unknown as WorkspaceGit;
  return { git, state };
}

function setup(passes: () => boolean = () => true, timedOut = false) {
  const { git, state } = fakeGit();
  const run = vi.fn<CheckCommandRunner["run"]>(async (_cwd, command) => ({
    command,
    passed: passes(),
    exitCode: passes() ? 0 : 1,
    tail: "output",
    timedOut,
  }));
  const check = new IntegrationCheck({
    git,
    checkRunner: { run },
    folderSettings: { given: () => new Map() },
    restores: { run: (_folder, restore) => restore() },
    logger: getLogger("test"),
  });
  const request = { runId: "run", cwd: "folder", command: "pnpm test" };
  return { check, run, state, request };
}

describe("IntegrationCheck.run", () => {
  it("answers from the last run when the files have not changed", async () => {
    const { check, run, request } = setup();

    await check.run(request);
    const again = await check.run(request, { reuse: true });

    expect(again.passed).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs again for changed files, another command, or when asked to", async () => {
    const { check, run, state, request } = setup();

    await check.run(request);
    state.tree = "tree-2";
    await check.run(request, { reuse: true });
    await check.run({ ...request, command: "pnpm lint" }, { reuse: true });
    await check.run({ ...request, command: "pnpm lint" });

    expect(run).toHaveBeenCalledTimes(4);
  });

  it("does not keep a run that timed out", async () => {
    const { check, run, request } = setup(() => false, true);

    await check.run(request);
    await check.run(request, { reuse: true });

    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("IntegrationCheck.checkMerge", () => {
  it("returns the merge's outcome even when the check cannot run", async () => {
    const { git, state } = fakeGit();
    const warned = vi.fn();
    const check = new IntegrationCheck({
      git: { ...git, headCommit: async () => "abc" } as WorkspaceGit,
      checkRunner: {
        run: async () => {
          throw new Error("spawn failed");
        },
      },
      folderSettings: { given: () => new Map() },
      restores: { run: (_folder, restore) => restore() },
      logger: { ...getLogger("test"), warn: warned },
    });

    const outcome = await check.checkMerge(
      {
        run: { id: "run" } as never,
        project: {} as never,
        taskId: "a",
        cwd: "folder",
        command: "pnpm test",
        checks: { compareWithBase: async () => null },
        signal: new AbortController().signal,
      },
      async () => {
        state.tree = "tree-2";
        return { ok: true };
      },
    );

    expect(warned).toHaveBeenCalledWith("could not check a merge", expect.anything());
    expect(outcome).toEqual({ ok: true });
  });
});
