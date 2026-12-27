import type { Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { deleteThreadQuestion, keptWorktreeNotice } from "./deleteThread.js";

const WORKTREE = { path: "D:\\data\\worktrees\\t-1", branch: "chorus/fix", baseRef: "main" };

function questionFor(change: Pick<Thread, "worktree" | "team">): string {
  const modal = deleteThreadQuestion(change as Thread);
  return modal.kind === "confirm" ? modal.body : "";
}

describe("deleteThreadQuestion", () => {
  it("tells what is deleted with the thread's own worktree and what stays", () => {
    const body = questionFor({ worktree: WORKTREE, team: null });
    expect(body).toContain("ignored files in it, such as .env");
    expect(body).toContain('The branch "chorus/fix" stays.');
    expect(body.split("\n").at(-1)).toBe(WORKTREE.path);
  });

  it("names no worktree when none is deleted", () => {
    const team = { runId: "r", taskId: "t", role: "worker" } as const;
    for (const change of [
      { worktree: null, team: null },
      { worktree: WORKTREE, team },
    ]) {
      expect(questionFor(change)).toBe(
        "The thread and its transcript are removed. This cannot be undone.",
      );
    }
  });
});

describe("keptWorktreeNotice", () => {
  it("gives the reason and the folder", () => {
    const kept = { path: WORKTREE.path, reason: "It is on no branch." };
    expect(keptWorktreeNotice(kept)).toMatchObject({
      kind: "notice",
      rows: [kept.reason, kept.path],
    });
  });
});
