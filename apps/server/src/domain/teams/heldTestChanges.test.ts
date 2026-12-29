import type { Diff } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { getLogger } from "@/lib/logger.js";
import { aProject, aProviderEntry, aTeamRun } from "@tests/support/entities.js";
import { folderSettingsFor } from "@tests/support/folderSettings.js";

import { holdTestChanges, withApprovalNotes } from "./heldTestChanges.js";

function diffOf(kind: "delete" | "modify"): Diff {
  return {
    baseRef: "before",
    files: [
      {
        path: "tests/a.test.ts",
        kind,
        additions: 0,
        deletions: 1,
        patch: "",
        binary: false,
        truncated: false,
      },
    ],
  };
}

function setup(diff: Diff) {
  const entry = aProviderEntry("claude-main");
  const notices: string[] = [];
  const held: string[] = [];
  const createTeamThread = vi.fn();
  const git = { diff: async () => diff } as unknown as WorkspaceGit;
  const deps = {
    git,
    folderSettings: folderSettingsFor(git),
    threads: { createTeamThread } as unknown as ThreadServicePort,
    providers: {
      listEntries: () => [entry],
      getEntry: () => entry,
    } as unknown as ProviderRegistryPort,
    logger: getLogger("test"),
    onNotice: (_runId: string, text: string) => notices.push(text),
    onHeld: (_runId: string, reason: string) => held.push(reason),
  };
  const change = {
    run: aTeamRun({ id: "run" }),
    project: aProject({}),
    task: null,
    helper: "fixer" as const,
    author: { profileId: "claude-main", model: "opus" },
    cwd: "folder",
    from: "before",
  };
  return { deps, change, notices, held, createTeamThread };
}

describe("holdTestChanges", () => {
  it("holds nothing when the turn left the tests alone", async () => {
    const { deps, change, held } = setup(diffOf("modify"));

    await expect(holdTestChanges(deps, change)).resolves.toBeNull();
    expect(held).toEqual([]);
  });

  it("holds the run, and says so when nobody else can give a second opinion", async () => {
    const { deps, change, held, notices, createTeamThread } = setup(diffOf("delete"));

    const result = await holdTestChanges(deps, change);
    await result?.secondOpinion();

    expect(held).toEqual([result?.reason]);
    expect(result?.reason).toContain("deleted the test file tests/a.test.ts");
    expect(notices.at(-1)).toContain("No reviewer from another provider");
    expect(createTeamThread).not.toHaveBeenCalled();
  });
});

describe("withApprovalNotes", () => {
  it("adds what needs approval below the summary, and nothing when there is nothing", () => {
    expect(withApprovalNotes("Done.", [])).toBe("Done.");
    expect(withApprovalNotes("Done.", ["a", "b"])).toBe(
      "Done.\n\n## Needs your approval\n- a\n- b",
    );
  });
});
