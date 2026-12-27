import type { ProviderEntry, TeamRun, TeamRunStatus, TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  boardColumns,
  columnId,
  groupTasksByAgent,
  latestReview,
  openQuestions,
  progress,
  taskActionState,
  taskStatusLabel,
} from "./board";
import { attentionCount, formatElapsed, gateAnnouncement, isAtGate, phases } from "./phaseModel";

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

function aRun(status: TeamRunStatus, patch: Partial<TeamRun> = {}): TeamRun {
  return {
    id: "r1",
    projectId: "p1",
    goal: "Goal",
    status,
    options: {
      conductor: { profileId: "claude", model: "opus-5.5" },
      routing: {
        easy: [{ profileId: "claude", model: "opus-5.5" }],
        medium: [{ profileId: "claude", model: "opus-5.5" }],
        hard: [{ profileId: "claude", model: "opus-5.5" }],
        hardest: [{ profileId: "claude", model: "opus-5.5" }],
        reviewers: [{ profileId: "codex", model: "gpt-6.2-sol" }],
        judges: [{ profileId: "claude", model: "opus-5.5" }],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 85,
    },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: "main",
    integrationBranch: "chorus/team/r1",
    summary: null,
    failure: null,
    createdAt: "2026-12-06T10:00:00.000Z",
    updatedAt: "2026-12-06T10:15:00.000Z",
    ...patch,
  };
}

describe("board columns and agent grouping", () => {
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

  it("groups tasks by assigned agent with unassigned placed last", () => {
    const providers: ProviderEntry[] = [
      {
        profile: {
          id: "claude",
          kind: "claude",
          label: "Claude",
          binaryPath: null,
          enabled: true,
          lean: false,
          maxConcurrentSessions: 2,
        },
        capabilities: {
          permissionModes: ["ask"],
          supportsInterrupt: true,
          supportsResume: true,
          supportsFork: false,
          supportsSteer: false,
          supportsModelSwitch: true,
          supportsModeSwitch: true,
          supportsApprovals: true,
          supportsQuestions: true,
          supportsSystemPromptAppend: true,
          supportsMcpInjection: true,
          supportsImages: true,
          streamsCommandOutput: true,
          hasBackgroundWork: false,
          reportsQuota: true,
        },
        status: null,
        quota: null,
      },
    ];
    const assigned = aTask("running", {
      id: "a",
      assignee: { profileId: "claude", model: "opus-5.5" },
    });
    const unassigned = aTask("pending", { id: "b" });
    const groups = groupTasksByAgent([unassigned, assigned], providers);

    expect(groups.map((g) => g.label)).toEqual(["Claude · opus-5.5", "Unassigned"]);
  });
});

describe("4-phase model and elapsed formatting", () => {
  it("aligns all 4 phases cleanly so every phase is reachable", () => {
    expect(phases("planning").map((p) => p.state)).toEqual(["active", "todo", "todo", "todo"]);
    expect(phases("awaiting_plan_approval").map((p) => p.state)).toEqual([
      "attention",
      "todo",
      "todo",
      "todo",
    ]);
    expect(phases("running").map((p) => p.state)).toEqual(["done", "active", "todo", "todo"]);
    expect(phases("integrating").map((p) => p.state)).toEqual(["done", "done", "active", "todo"]);
    expect(phases("awaiting_final_approval").map((p) => p.state)).toEqual([
      "done",
      "done",
      "done",
      "attention",
    ]);
    expect(phases("completed").every((p) => p.state === "done")).toBe(true);
  });

  it("announces approval gates for screen readers", () => {
    expect(gateAnnouncement("awaiting_plan_approval")).toContain("approval");
    expect(gateAnnouncement("awaiting_final_approval")).toContain("final approval");
    expect(gateAnnouncement("running")).toBe("");
  });

  it("formats elapsed time in MM:SS and H:MM:SS", () => {
    const start = "2026-12-06T10:00:00.000Z";
    expect(formatElapsed(start, "2026-12-06T10:04:09.000Z")).toBe("04:09");
    expect(formatElapsed(start, "2026-12-06T11:05:02.000Z")).toBe("1:05:02");
  });
});

describe("progress, reviews and server preconditions", () => {
  it("counts settled, merged and working tasks accurately", () => {
    const result = progress([
      aTask("merged"),
      aTask("skipped"),
      aTask("running"),
      aTask("in_review"),
      aTask("pending"),
    ]);

    expect(result).toEqual({ done: 2, merged: 1, working: 2, total: 5, percent: 40 });
  });

  it("extracts lowest score and issues of the latest review round only", () => {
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
          score: 88,
          summary: "",
          issues: [],
        },
      ],
    });

    const review = latestReview(task);
    expect(review.round).toBe(2);
    expect(review.score).toBe(88);
    expect(review.issues).toEqual([]);
  });

  it("matches server TeamService preconditions for assign, retry and skip", () => {
    const running = aRun("running");
    const planGate = aRun("awaiting_plan_approval");
    const completed = aRun("completed");

    expect(taskActionState(planGate, aTask("pending"))).toMatchObject({
      canAssign: true,
      canRetry: false,
      canSkip: false,
    });
    expect(taskActionState(running, aTask("escalated"))).toMatchObject({
      canAssign: true,
      canRetry: true,
      canSkip: true,
    });
    expect(taskActionState(running, aTask("running"))).toMatchObject({
      canAssign: false,
      canRetry: false,
      canSkip: false,
    });
    const outage = { profileId: "claude", nextTryAt: "2026-12-27T05:05:00.000Z" };
    expect(taskActionState(running, aTask("running", { outage }))).toMatchObject({
      canAssign: true,
      canRetry: true,
      canSkip: true,
    });
    const parked = { profileId: "claude", until: "", opensAt: "", canStartAnyway: false };
    expect(taskActionState(running, aTask("ready", { parked }))).toMatchObject({
      canAssign: true,
      canRetry: true,
      canSkip: true,
    });
    expect(taskActionState(running, aTask("in_review", { parked }))).toMatchObject({
      canAssign: false,
      canRetry: true,
      canSkip: true,
    });
    expect(taskActionState(running, aTask("skipped"))).toMatchObject({
      canAssign: false,
      canRetry: false,
      canSkip: false,
    });
    expect(taskActionState(completed, aTask("failed"))).toMatchObject({
      canAssign: false,
      canRetry: false,
      canSkip: false,
    });
  });

  it("reads a task's open questions, those of finished pipeline stages while it still works", () => {
    const result = (questions: string[]) => ({
      summary: "Done",
      filesChanged: [],
      checks: [],
      openQuestions: questions,
    });
    const pipeline = {
      worktreePath: "C:/wt",
      baseRef: "abc123",
      currentStageIndex: 1,
      completedStages: [
        {
          stageId: "draft",
          title: "Draft",
          threadId: "th-1",
          assignee: { profileId: "claude", model: "opus-5.5" },
          result: result(["Which format?"]),
          completedAt: "",
        },
      ],
    };
    expect(openQuestions(aTask("running"))).toEqual([]);
    expect(openQuestions(aTask("running", { pipeline }))).toEqual(["Which format?"]);
    expect(
      openQuestions(aTask("merged", { pipeline, result: result([" Which format? ", ""]) })),
    ).toEqual(["Which format?"]);
  });

  it("treats gates and attention counts properly and labels every status", () => {
    expect(isAtGate("awaiting_plan_approval")).toBe(true);
    expect(isAtGate("awaiting_final_approval")).toBe(true);
    expect(isAtGate("running")).toBe(false);
    expect(attentionCount(aRun("awaiting_final_approval"), [aTask("escalated")])).toBe(2);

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
