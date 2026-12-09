import { evaluateWriteBoundary, type Diff, type DiffFile, type TeamTask } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGit } from "@/domain/git/workspaceGit.js";

import {
  completeWithChanges,
  NOOP_HANDOFF_RECORDER,
  pathsChangedSince,
  readOnlyBoundary,
  readOnlyHandoff,
  workerHandoff,
  worktreeBoundary,
} from "./teamHandoffs.js";
import type { HandoffTicket } from "./teamPorts.js";

const ASSIGNEE = { profileId: "claude-main", model: "opus" };

function aTask(kind: TeamTask["planned"]["kind"]): TeamTask {
  return {
    runId: "run-1",
    id: "alpha",
    planned: {
      id: "alpha",
      title: "Build alpha",
      brief: "Write alpha.txt",
      dependsOn: [],
      area: ["alpha.txt"],
      kind,
      difficulty: "easy",
      topology: "solo",
      acceptance: ["alpha.txt exists"],
    },
    status: "ready",
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 0,
    reviewRound: 0,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: "2026-12-09T02:00:00.000Z",
  };
}

function aDiffFile(file: Partial<DiffFile> & Pick<DiffFile, "path">): DiffFile {
  return {
    kind: "modify",
    additions: 1,
    deletions: 0,
    patch: "",
    binary: false,
    truncated: false,
    ...file,
  };
}

function aGit(files: DiffFile[]) {
  const diff = vi.fn((): Promise<Diff> => Promise.resolve({ baseRef: "base", files }));
  return { git: { diff } as unknown as WorkspaceGit, diff };
}

describe("write boundaries", () => {
  it("lets a coder change files in its worktree but not git's own", () => {
    const boundary = worktreeBoundary();
    expect(boundary.mode).toBe("isolated_worktree");
    expect(evaluateWriteBoundary(boundary, ["src/a.ts", ".git/config"])).toEqual([
      { path: ".git/config", reason: "forbidden" },
    ]);
  });

  it("flags every changed path for a read-only specialist", () => {
    expect(evaluateWriteBoundary(readOnlyBoundary(), ["src/a.ts"])).toEqual([
      { path: "src/a.ts", reason: "read_only" },
    ]);
  });

  it("hands out a fresh boundary each time", () => {
    expect(worktreeBoundary()).not.toBe(worktreeBoundary());
    expect(readOnlyBoundary()).not.toBe(readOnlyBoundary());
  });
});

describe("handoff requests", () => {
  it.each([
    ["implement", "coder"],
    ["research", "thinker"],
    ["test", "verifier"],
    ["docs", "voice"],
  ] as const)("sends a %s task to the %s role in a worktree", (kind, role) => {
    expect(workerHandoff(aTask(kind), ASSIGNEE, "Worker: Build alpha")).toEqual({
      toRole: role,
      assignee: ASSIGNEE,
      objective: "Worker: Build alpha",
      acceptanceChecks: ["alpha.txt exists"],
      writeBoundary: worktreeBoundary(),
    });
  });

  it("lets a pipeline stage override the task's kind", () => {
    expect(workerHandoff(aTask("implement"), ASSIGNEE, "Stage 2/2", "docs").toRole).toBe("voice");
  });

  it("allows an unassigned worker", () => {
    expect(workerHandoff(aTask("implement"), null, "Fix").assignee).toBeNull();
  });

  it("builds a read-only request for a reviewer or judge", () => {
    expect(readOnlyHandoff(aTask("implement"), ASSIGNEE, "chair", "Judge candidates")).toEqual({
      toRole: "chair",
      assignee: ASSIGNEE,
      objective: "Judge candidates",
      acceptanceChecks: ["alpha.txt exists"],
      writeBoundary: readOnlyBoundary(),
    });
  });
});

describe("pathsChangedSince", () => {
  it("lists changed files without asking git for patches", async () => {
    const { git, diff } = aGit([aDiffFile({ path: "a.ts" }), aDiffFile({ path: "b.ts" })]);

    expect(await pathsChangedSince(git, "C:/wt", "base")).toEqual(["a.ts", "b.ts"]);
    expect(diff).toHaveBeenCalledWith("C:/wt", "base", "worktree", {
      maxFileBytes: 0,
      maxTotalBytes: 0,
    });
  });

  it("reports both ends of a rename", async () => {
    const { git } = aGit([aDiffFile({ path: "new.ts", oldPath: "old.ts", kind: "rename" })]);
    expect(await pathsChangedSince(git, "C:/wt", "base")).toEqual(["old.ts", "new.ts"]);
  });
});

describe("completeWithChanges", () => {
  function aTicket() {
    const complete = vi.fn(async (touched: () => Promise<readonly string[]>) => {
      await touched();
    });
    return { ticket: { complete } satisfies HandoffTicket, complete };
  }

  it("measures the worktree against its ref", async () => {
    const { git, diff } = aGit([aDiffFile({ path: "a.ts" })]);
    const { ticket, complete } = aTicket();

    await completeWithChanges(ticket, git, { cwd: "C:/wt", ref: "HEAD" });

    expect(complete).toHaveBeenCalledTimes(1);
    expect(diff).toHaveBeenCalledWith("C:/wt", "HEAD", "worktree", expect.any(Object));
  });

  it("reports no paths and never touches git when there is no worktree", async () => {
    const { git, diff } = aGit([]);
    const touched: string[][] = [];
    const ticket: HandoffTicket = {
      complete: async (supplier) => {
        touched.push([...(await supplier())]);
      },
    };

    await completeWithChanges(ticket, git, null);

    expect(touched).toEqual([[]]);
    expect(diff).not.toHaveBeenCalled();
  });
});

describe("the default recorder", () => {
  it("returns a ticket that completes without running the supplier", async () => {
    const supplier = vi.fn(() => Promise.resolve(["a.ts"]));
    const ticket = NOOP_HANDOFF_RECORDER.open(workerHandoff(aTask("implement"), ASSIGNEE, "x"));

    await expect(ticket.complete(supplier)).resolves.toBeUndefined();
    expect(supplier).not.toHaveBeenCalled();
  });
});
