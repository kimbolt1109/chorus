import type { TeamTask } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { aTeamTask } from "@tests/support/entities.js";

import { mergedWorkFor } from "./mergedWork.js";

const task = (id: string, overrides: Partial<TeamTask> = {}): TeamTask =>
  aTeamTask({
    id,
    planned: { ...aTeamTask().planned, id, title: `Title of ${id}`, dependsOn: [] },
    status: "merged",
    reviewedCommit: `commit of ${id}`,
    result: { summary: "Done", filesChanged: [`${id}.ts`], checks: [], openQuestions: [] },
    ...overrides,
  });

describe("the merged work a worker is told of", () => {
  it("is looked up in one question to git, however many tasks there are", async () => {
    const others = Array.from({ length: 30 }, (_, i) => task(`t${i}`));
    const unreviewed = task("own-branch", { reviewedCommit: undefined, branch: "task/own" });
    const commitsIn = vi.fn(async (_cwd: string, commits: readonly string[]) =>
      commits.filter((commit) => commit !== "commit of t7"),
    );
    const me = task("me", { status: "pending", result: null });

    const { alsoMerged } = await mergedWorkFor(
      { commitsIn },
      [...others, unreviewed, me],
      me,
      "C:/work/me",
    );

    expect(alsoMerged!.map(({ id }) => id)).toEqual([
      ...others.map(({ id }) => id).filter((id) => id !== "t7"),
      "own-branch",
    ]);
    expect(commitsIn).toHaveBeenCalledOnce();
    expect(commitsIn.mock.calls[0]![1]).toContain("task/own");
  });

  it("asks git nothing when no other task is merged, or the worker has no folder", async () => {
    const commitsIn = vi.fn(async () => []);
    const me = task("me", { status: "pending", result: null });
    expect(await mergedWorkFor({ commitsIn }, [me], me, "C:/work/me")).toEqual({
      dependencies: [],
      alsoMerged: [],
    });
    expect(await mergedWorkFor({ commitsIn }, [task("t1"), me], me, null)).toEqual({
      dependencies: [],
    });
    expect(commitsIn).not.toHaveBeenCalled();
  });
});
