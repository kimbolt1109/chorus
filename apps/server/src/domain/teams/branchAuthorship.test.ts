import type { TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";
import { aTeamTask } from "@tests/support/entities.js";

import { noteBranchAuthor, type AuthorTurn } from "./branchAuthorship.js";
import type { TeamPersistence } from "./teamPersistence.js";

const TURN: AuthorTurn = {
  runId: "run",
  taskId: "alpha",
  profileId: "codex-main",
  cwd: "/wt",
  freshBranch: false,
  measure: "files",
  signal: new AbortController().signal,
};

function setup(branchAuthors: string[]) {
  let task: TeamTask = aTeamTask({ branchAuthors });
  let tree = "before";
  const git = {
    snapshot: async () => tree,
    headCommit: async () => "head",
  } as unknown as WorkspaceGit;
  const persistence: Pick<TeamPersistence, "insist" | "updateTask"> = {
    insist: async (write) => write(),
    updateTask: (_run, _task, mutate) => {
      task = mutate(task);
      return task;
    },
  };
  return {
    deps: { git, persistence },
    authors: () => task.branchAuthors,
    write: () => {
      tree = "after";
    },
  };
}

describe("noteBranchAuthor", () => {
  it("counts the worker before its turn and keeps it when the turn changed something", async () => {
    const { deps, authors, write } = setup(["claude-main"]);

    const settle = await noteBranchAuthor(deps, TURN);
    expect(authors()).toEqual(["claude-main", "codex-main"]);
    write();
    await settle();

    expect(authors()).toEqual(["claude-main", "codex-main"]);
  });

  it("takes a turn that changed nothing back, but not what was recorded before it", async () => {
    const fresh = setup(["claude-main"]);
    const again = setup(["codex-main"]);

    await (
      await noteBranchAuthor(fresh.deps, TURN)
    )();
    await (
      await noteBranchAuthor(again.deps, TURN)
    )();

    expect(fresh.authors()).toEqual(["claude-main"]);
    expect(again.authors()).toEqual(["codex-main"]);
  });

  it("forgets the writers of another branch", async () => {
    const { deps, authors, write } = setup(["claude-main"]);

    const settle = await noteBranchAuthor(deps, { ...TURN, freshBranch: true });
    write();
    await settle();

    expect(authors()).toEqual(["codex-main"]);
  });
});
