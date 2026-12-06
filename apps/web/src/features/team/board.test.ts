import type { TeamRun, TeamRunStatus, TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  attentionCount,
  boardColumns,
  columnId,
  isAtGate,
  latestIssues,
  latestScore,
  phases,
  progress,
  taskStatusLabel,
} from "./board";

function aTask(status: TeamTask["status"], patch: Partial<TeamTask> = {}): TeamTask {
  return {
    runId: "r1",
    id: "t1",
    planned: {
      id: "t1",
      title: "Task",
      brief: "b",
      dependsOn: [],
      area: [],
      kind: "implement",
      difficulty: "easy",
      topology: "solo",
      acceptance: ["a"],
    },
    status,
    assignee: null,
    workerThreadIds: [],
    activeThreadId: null,
    branch: null,
    attempts: 0,
    reviewRound: 0,
    result: null,
    verdicts: [],
    escalation: null,
    updatedAt: "",
    ...patch,
  };
}

describe("board columns", () => {
  it("always returns the four columns in order, even when empty", () => {
    const columns = boardColumns([]);

    expect(columns.map((column) => column.id)).toEqual(["waiting", "working", "review", "done"]);
    expect(columns.every((column) => column.tasks.length === 0)).toBe(true);
  });

  it("sorts each task status into its column", () => {
    expect(columnId("pending")).toBe("waiting");
    expect(columnId("ready")).toBe("waiting");
    expect(columnId("escalated")).toBe("waiting");
    expect(columnId("failed")).toBe("waiting");
    expect(columnId("running")).toBe("working");
    expect(columnId("merging")).toBe("working");
    expect(columnId("in_review")).toBe("review");
    expect(columnId("awaiting_judge")).toBe("review");
    expect(columnId("merged")).toBe("done");
    expect(columnId("skipped")).toBe("done");
  });

  it("groups tasks and keeps them in their column", () => {
    const merged = aTask("merged", { id: "a" });
    const escalated = aTask("escalated", { id: "b" });
    const running = aTask("running", { id: "c" });

    const columns = boardColumns([merged, escalated, running]);

    expect(columns.find((c) => c.id === "done")?.tasks).toEqual([merged]);
    expect(columns.find((c) => c.id === "waiting")?.tasks).toEqual([escalated]);
    expect(columns.find((c) => c.id === "working")?.tasks).toEqual([running]);
  });
});

describe("phases", () => {
  it("marks earlier phases done and the current one active while running", () => {
    const states = phases("running");

    expect(states.map((phase) => phase.state)).toEqual(["done", "active", "todo", "todo", "todo"]);
  });

  it("shows the plan gate as needing attention", () => {
    expect(phases("awaiting_plan_approval")[0]?.state).toBe("attention");
  });

  it("shows the final gate at the finish phase", () => {
    const states = phases("awaiting_final_approval");

    expect(states.map((phase) => phase.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "attention",
    ]);
  });

  it("marks every phase done once the run completes", () => {
    expect(phases("completed").every((phase) => phase.state === "done")).toBe(true);
  });
});

describe("progress and scores", () => {
  it("counts merged, skipped and cancelled tasks as settled", () => {
    const result = progress([
      aTask("merged"),
      aTask("skipped"),
      aTask("running"),
      aTask("pending"),
    ]);

    expect(result).toEqual({ done: 2, total: 4, percent: 50 });
  });

  it("reports zero progress for an empty plan", () => {
    expect(progress([])).toEqual({ done: 0, total: 0, percent: 0 });
  });

  it("uses the lowest score of the latest review round", () => {
    const task = aTask("in_review", {
      verdicts: [
        {
          id: "v1",
          taskId: "t1",
          round: 1,
          reviewer: { profileId: "p", model: "m" },
          threadId: "x",
          independent: true,
          at: "2026-12-06T10:00:00.000Z",
          decision: "fail",
          score: 40,
          summary: "",
          issues: [],
        },
        {
          id: "v2",
          taskId: "t1",
          round: 2,
          reviewer: { profileId: "p", model: "m" },
          threadId: "x",
          independent: true,
          at: "2026-12-06T10:00:00.000Z",
          decision: "pass",
          score: 88,
          summary: "",
          issues: [],
        },
        {
          id: "v3",
          taskId: "t1",
          round: 2,
          reviewer: { profileId: "q", model: "m" },
          threadId: "y",
          independent: true,
          at: "2026-12-06T10:00:00.000Z",
          decision: "pass",
          score: 95,
          summary: "",
          issues: [],
        },
      ],
    });

    expect(latestScore(task)).toBe(88);
  });

  it("returns null for a task with no verdicts", () => {
    expect(latestScore(aTask("running"))).toBeNull();
  });

  it("collects the issues of the latest round only", () => {
    const issue = { severity: "major" as const, description: "broken" };
    const task = aTask("in_review", {
      verdicts: [
        {
          id: "v1",
          taskId: "t1",
          round: 1,
          reviewer: { profileId: "p", model: "m" },
          threadId: "x",
          independent: true,
          at: "2026-12-06T10:00:00.000Z",
          decision: "fail",
          score: 40,
          summary: "",
          issues: [issue],
        },
        {
          id: "v2",
          taskId: "t1",
          round: 2,
          reviewer: { profileId: "p", model: "m" },
          threadId: "x",
          independent: true,
          at: "2026-12-06T10:00:00.000Z",
          decision: "pass",
          score: 90,
          summary: "",
          issues: [],
        },
      ],
    });

    expect(latestIssues(task)).toEqual([]);
  });
});

describe("gates and attention", () => {
  it.each<TeamRunStatus>(["awaiting_plan_approval", "awaiting_final_approval"])(
    "treats %s as a gate",
    (status) => {
      expect(isAtGate(status)).toBe(true);
    },
  );

  it("does not treat running as a gate", () => {
    expect(isAtGate("running")).toBe(false);
  });

  it("counts escalations plus an open gate", () => {
    const run = { status: "running" } as TeamRun;
    expect(attentionCount(run, [aTask("escalated"), aTask("failed"), aTask("running")])).toBe(2);

    const gated = { status: "awaiting_final_approval" } as TeamRun;
    expect(attentionCount(gated, [aTask("escalated")])).toBe(2);
  });

  it("labels every task status", () => {
    const statuses: TeamTask["status"][] = [
      "pending",
      "ready",
      "running",
      "awaiting_judge",
      "judging",
      "awaiting_review",
      "in_review",
      "reviewed",
      "passed",
      "merging",
      "merged",
      "failed",
      "escalated",
      "skipped",
      "cancelled",
    ];
    for (const status of statuses) expect(taskStatusLabel(status).length).toBeGreaterThan(0);
  });
});
