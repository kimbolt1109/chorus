import { describe, expect, it } from "vitest";

import { branchWriters } from "./branchWriters.js";
import { CLAUDE, CODEX, OPUS, teamTask } from "./team.fixtures.js";

const PIPELINE = {
  currentStageIndex: 1,
  completedStages: [
    {
      stageId: "draft",
      title: "Draft",
      threadId: "t",
      assignee: OPUS,
      result: { summary: "done", filesChanged: [], checks: [], openQuestions: [] },
      completedAt: "2026-12-06T00:00:00.000Z",
    },
  ],
  worktreePath: null,
  baseRef: null,
};

describe("branchWriters", () => {
  it("takes what was recorded, even when that is nobody", () => {
    const task = teamTask("a", "ready", { branchAuthors: [CODEX], pipeline: PIPELINE });

    expect(branchWriters(task)).toEqual([CODEX]);
    expect(branchWriters({ ...task, branchAuthors: [] })).toEqual([]);
  });

  it("names the finished stages' authors for a task saved before writers were recorded", () => {
    expect(branchWriters(teamTask("a", "ready", { pipeline: PIPELINE }))).toEqual([CLAUDE]);
    expect(branchWriters(teamTask("a", "ready"))).toEqual([]);
  });
});
