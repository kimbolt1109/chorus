import { describe, expect, it } from "vitest";

import { nextTeamActions } from "./scheduler.js";
import type { TeamAction } from "./scheduling/teamActions.js";
import {
  AGY,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  reviewVerdict,
  routingTable,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "./team.fixtures.js";
import type { TeamRunStatus, TeamTaskStatus } from "./teamModel.js";
import type { PipelineStage } from "./teamPlan.js";

function types(actions: TeamAction[]): string[] {
  return actions.map((action) => action.type);
}

const ALL_SETTLED: TeamTaskStatus[] = ["merged", "failed", "skipped", "cancelled"];

describe("nextTeamActions: run status (rule a)", () => {
  it.each<TeamRunStatus>([
    "planning",
    "awaiting_plan_approval",
    "integrating",
    "awaiting_final_approval",
    "completed",
    "failed",
    "cancelled",
  ])("returns nothing when the run is %s", (runStatus) => {
    const input = schedulerInput([teamTask("a", "ready")], { runStatus });
    expect(nextTeamActions(input)).toEqual([]);
  });
});

describe("nextTeamActions: slot accounting and order (rule b)", () => {
  it("subtracts open workers, reviewers and judges from maxParallel", () => {
    const tasks = [
      teamTask("a", "ready", { planned: { area: ["src/a"] } }),
      teamTask("b", "ready", { planned: { area: ["src/b"] } }),
    ];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 3 },
      active: { workers: { [CLAUDE]: 1 }, judges: { [CODEX]: 1 } },
    });
    expect(types(nextTeamActions(input))).toEqual(["start_worker"]);
  });

  it("starts nothing new when the open sessions already fill maxParallel", () => {
    const input = schedulerInput([teamTask("a", "ready")], {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 }, reviewers: { [AGY]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("gives the last slot to a review before a new task", () => {
    const tasks = [
      teamTask("fresh", "ready"),
      teamTask("done", "awaiting_review", { assignee: OPUS }),
    ];
    const input = schedulerInput(tasks, { options: { maxParallel: 1, reviewersPerTask: 1 } });
    expect(types(nextTeamActions(input))).toEqual(["start_reviews"]);
  });

  it("evaluates reviewed, passed, awaiting_review, awaiting_judge, pending, ready in that order", () => {
    const tasks = [
      teamTask("t-ready", "ready"),
      teamTask("t-pending", "pending", { planned: { dependsOn: ["t-merged"] } }),
      teamTask("t-judge", "awaiting_judge"),
      teamTask("t-review", "awaiting_review", { assignee: OPUS }),
      teamTask("t-passed", "passed"),
      teamTask("t-reviewed", "reviewed", {
        reviewRound: 1,
        verdicts: [reviewVerdict("t-reviewed", 1)],
      }),
      teamTask("t-merged", "merged"),
    ];
    const input = schedulerInput(tasks, { options: { maxParallel: 8, reviewersPerTask: 1 } });
    expect(
      nextTeamActions(input).map((action) => ("taskId" in action ? action.taskId : action.type)),
    ).toEqual(["t-reviewed", "t-passed", "t-review", "t-judge", "t-pending", "t-ready"]);
  });

  it("orders tasks within a status by their position in the plan", () => {
    const first = teamTask("first", "passed");
    const second = teamTask("second", "passed");
    const input = schedulerInput([second, first]);
    const plan = input.run.plan;
    if (!plan) throw new Error("fixture run has a plan");
    input.run = { ...input.run, plan: { ...plan, tasks: [first.planned, second.planned] } };
    expect(nextTeamActions(input)).toEqual([{ type: "merge_task", taskId: "first" }]);
  });
});

describe("nextTeamActions: reviewed tasks (rule c)", () => {
  it("marks a task passed when every reviewer of the round passed it", () => {
    const task = teamTask("a", "reviewed", { reviewRound: 1, verdicts: [reviewVerdict("a", 1)] });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      { type: "mark_task", taskId: "a", status: "passed" },
    ]);
  });

  it("sends the merged issues back when a reviewer asked for changes", () => {
    const issue = { severity: "major" as const, file: "a.ts", description: "Wrong." };
    const task = teamTask("a", "reviewed", {
      reviewRound: 1,
      verdicts: [reviewVerdict("a", 1, { decision: "fail", score: 40, issues: [issue] })],
    });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      { type: "send_back", taskId: "a", issues: [issue] },
    ]);
  });

  const failedReview = () =>
    teamTask("a", "reviewed", {
      assignee: OPUS,
      reviewRound: 1,
      verdicts: [reviewVerdict("a", 1, { decision: "fail", score: 40 })],
    });

  it("holds a send-back until a session is free, then sends it", () => {
    const full = schedulerInput([failedReview()], {
      options: { maxParallel: 1 },
      active: { workers: { [CODEX]: 1 } },
    });
    expect(nextTeamActions(full)).toEqual([]);
    const free = schedulerInput([failedReview()], { options: { maxParallel: 1 } });
    expect(types(nextTeamActions(free))).toEqual(["send_back"]);
  });

  it("holds a send-back while the worker's profile is at its session limit", () => {
    const input = schedulerInput([failedReview()], {
      options: { maxParallel: 8 },
      active: { reviewers: { [CLAUDE]: 2 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("escalates with the review reason when the last round still fails", () => {
    const task = teamTask("a", "reviewed", {
      reviewRound: 3,
      verdicts: [
        reviewVerdict("a", 3, {
          decision: "fail",
          issues: [{ severity: "blocker", description: "Crash." }],
        }),
      ],
    });
    const [action] = nextTeamActions(schedulerInput([task]));
    expect(action).toMatchObject({ type: "mark_task", taskId: "a", status: "escalated" });
    expect(action && "reason" in action ? action.reason : "").toContain("1 blocker issue");
  });

  it("decides a reviewed task even when no slot is free", () => {
    const task = teamTask("a", "reviewed", { reviewRound: 1, verdicts: [reviewVerdict("a", 1)] });
    const input = schedulerInput([task], {
      options: { maxParallel: 1 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(types(nextTeamActions(input))).toEqual(["mark_task"]);
  });

  it("uses only the verdicts of the task's current round", () => {
    const task = teamTask("a", "reviewed", {
      reviewRound: 2,
      verdicts: [reviewVerdict("a", 1, { decision: "fail", score: 5 }), reviewVerdict("a", 2)],
    });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      { type: "mark_task", taskId: "a", status: "passed" },
    ]);
  });
});

describe("nextTeamActions: merging (rule d)", () => {
  it("merges only the earliest passed task", () => {
    const tasks = [teamTask("a", "passed"), teamTask("b", "passed")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([{ type: "merge_task", taskId: "a" }]);
  });

  it("waits while the server reports a merge in progress", () => {
    const input = schedulerInput([teamTask("a", "passed")], { active: { merging: true } });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("waits while a task is still in the merging state", () => {
    const tasks = [teamTask("a", "merging"), teamTask("b", "passed")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([]);
  });

  it("starts what depends on a merged task while its merge is still being checked", () => {
    const tasks = [
      teamTask("a", "merged"),
      teamTask("b", "ready", { planned: { dependsOn: ["a"] } }),
      teamTask("c", "passed", { planned: { area: ["src/c"] } }),
    ];
    const input = schedulerInput(tasks, { active: { merging: true } });
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "start_worker", taskId: "b" }),
    ]);
  });

  it("merges without needing a free slot", () => {
    const input = schedulerInput([teamTask("a", "passed")], {
      options: { maxParallel: 1 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(types(nextTeamActions(input))).toEqual(["merge_task"]);
  });
});

describe("nextTeamActions: pending tasks (rule g)", () => {
  const dependent = (dependsOn: string[]) => teamTask("c", "pending", { planned: { dependsOn } });

  it("marks a task ready when it has no dependencies", () => {
    expect(nextTeamActions(schedulerInput([dependent([])]))).toEqual([
      { type: "mark_task", taskId: "c", status: "ready" },
    ]);
  });

  it("marks a task ready when every dependency is merged or skipped", () => {
    const tasks = [teamTask("a", "merged"), teamTask("b", "skipped"), dependent(["a", "b"])];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([
      { type: "mark_task", taskId: "c", status: "ready" },
    ]);
  });

  it("keeps a task pending while a dependency is unfinished", () => {
    const tasks = [teamTask("a", "merged"), teamTask("b", "running"), dependent(["a", "b"])];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([]);
  });

  it("keeps a task pending while a dependency needs the user", () => {
    const tasks = [teamTask("a", "escalated"), dependent(["a"])];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([]);
  });

  it.each<TeamTaskStatus>(["failed", "cancelled"])(
    "skips a task whose dependency is %s",
    (status) => {
      const tasks = [teamTask("a", status), dependent(["a"])];
      expect(nextTeamActions(schedulerInput(tasks))).toEqual([
        { type: "mark_task", taskId: "c", status: "skipped", reason: `dependency a ${status}` },
      ]);
    },
  );

  it("skips a task with a broken dependency even if another dependency is unfinished", () => {
    const tasks = [teamTask("a", "running"), teamTask("b", "failed"), dependent(["a", "b"])];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([
      { type: "mark_task", taskId: "c", status: "skipped", reason: "dependency b failed" },
    ]);
  });

  it("skips only direct dependents in one call", () => {
    const tasks = [
      teamTask("a", "failed"),
      teamTask("b", "pending", { planned: { dependsOn: ["a"] } }),
      teamTask("c", "pending", { planned: { dependsOn: ["b"] } }),
    ];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([
      { type: "mark_task", taskId: "b", status: "skipped", reason: "dependency a failed" },
    ]);
  });

  it("escalates a task whose dependency is not in the plan instead of waiting forever", () => {
    expect(nextTeamActions(schedulerInput([dependent(["ghost"])]))).toEqual([
      { type: "mark_task", taskId: "c", status: "escalated", reason: "dependency ghost missing" },
    ]);
  });

  it("keeps the run waiting on a task escalated for a missing dependency", () => {
    const tasks = [teamTask("a", "merged"), teamTask("c", "escalated")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([]);
  });

  it("does not start a task in the same call that marks it ready", () => {
    expect(types(nextTeamActions(schedulerInput([dependent([])])))).toEqual(["mark_task"]);
  });
});

describe("nextTeamActions: completion (rule j)", () => {
  it("starts integration when every task merged", () => {
    const tasks = [teamTask("a", "merged"), teamTask("b", "merged")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([{ type: "start_integration" }]);
  });

  it("starts integration when some tasks merged and the rest failed, skipped or were cancelled", () => {
    const tasks = ALL_SETTLED.map((status, index) => teamTask(`t${index}`, status));
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([{ type: "start_integration" }]);
  });

  it("fails the run when no task merged", () => {
    const tasks = [teamTask("a", "failed"), teamTask("b", "cancelled"), teamTask("c", "skipped")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([
      { type: "fail_run", reason: "no task completed" },
    ]);
  });

  it("keeps the run waiting while a task needs the user", () => {
    const tasks = [teamTask("a", "merged"), teamTask("b", "escalated")];
    expect(nextTeamActions(schedulerInput(tasks))).toEqual([]);
  });

  it.each<TeamTaskStatus>([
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
  ])("does not complete the run while a task is %s", (status) => {
    const tasks = [teamTask("a", "merged"), teamTask("b", status)];
    const actions = nextTeamActions(schedulerInput(tasks));
    expect(actions).not.toContainEqual({ type: "start_integration" });
    expect(types(actions)).not.toContain("fail_run");
  });

  it.each<TeamTaskStatus>(["merged", "failed"])(
    "does not end the run on %s tasks while the last merge is still being checked",
    (status) => {
      const input = schedulerInput([teamTask("a", status)], { active: { merging: true } });
      expect(nextTeamActions(input)).toEqual([]);
    },
  );

  it("does nothing for a run without tasks", () => {
    expect(nextTeamActions(schedulerInput([]))).toEqual([]);
  });
});

describe("nextTeamActions: pipeline stages", () => {
  const draft: PipelineStage = {
    id: "draft",
    title: "Draft outline",
    brief: "Write draft.txt",
    kind: "research",
    difficulty: "easy",
  };
  const polish: PipelineStage = {
    id: "polish",
    title: "Polish deliverable",
    brief: "Update polish.txt",
    kind: "implement",
    difficulty: "easy",
  };
  const final: PipelineStage = {
    id: "final",
    title: "Final check",
    brief: "Check final.txt",
    kind: "test",
    difficulty: "hardest",
  };

  it("schedules stage 0 with the stage's own kind and difficulty", () => {
    const task = teamTask("staged", "ready", {
      planned: { topology: "pipeline", stages: [draft, polish] },
    });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      {
        type: "start_pipeline_stage",
        taskId: "staged",
        stageIndex: 0,
        stageId: "draft",
        assignee: GEMINI,
      },
    ]);
  });

  it("schedules the next stage after stage 0 completes, avoiding stage 0's profile", () => {
    const task = teamTask("staged", "ready", {
      planned: { topology: "pipeline", stages: [draft, { ...polish, difficulty: "easy" }] },
      pipeline: {
        currentStageIndex: 1,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft outline",
            threadId: "th-1",
            assignee: GEMINI,
            result: {
              summary: "Wrote draft.txt",
              filesChanged: ["draft.txt"],
              checks: [],
              openQuestions: [],
            },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        worktreePath: "/work/staged",
        baseRef: "abc123",
      },
    });
    const input = schedulerInput([task], {
      options: { routing: routingTable({ easy: [GEMINI, SOL] }) },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_pipeline_stage",
        taskId: "staged",
        stageIndex: 1,
        stageId: "polish",
        assignee: SOL,
      },
    ]);
  });

  it("moves to review after every stage completed", () => {
    const task = teamTask("staged", "ready", {
      planned: { topology: "pipeline", stages: [draft, polish] },
      pipeline: {
        currentStageIndex: 2,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft outline",
            threadId: "th-1",
            assignee: GEMINI,
            result: { summary: "draft", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
          {
            stageId: "polish",
            title: "Polish deliverable",
            threadId: "th-2",
            assignee: SOL,
            result: { summary: "polish", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        worktreePath: "/work/staged",
        baseRef: "abc123",
      },
    });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      { type: "mark_task", taskId: "staged", status: "awaiting_review" },
    ]);
  });

  it("escalates when the next stage's preferences are all out of quota", () => {
    const task = teamTask("staged", "ready", {
      planned: { topology: "pipeline", stages: [draft, final] },
      pipeline: {
        currentStageIndex: 1,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft outline",
            threadId: "th-1",
            assignee: GEMINI,
            result: { summary: "draft", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        worktreePath: null,
        baseRef: null,
      },
    });
    const input = schedulerInput([task], {
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "mark_task",
        taskId: "staged",
        status: "escalated",
        reason: "no provider with quota for hardest pipeline stage final",
        code: "no_quota",
      },
    ]);
  });

  it("escalates a pipeline task without stages instead of waiting forever", () => {
    const task = teamTask("staged", "ready", {
      planned: { topology: "solo" },
    });
    task.planned = { ...task.planned, topology: "pipeline" };
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      {
        type: "mark_task",
        taskId: "staged",
        status: "escalated",
        reason: "pipeline task has no stages",
      },
    ]);
  });

  it("reviews a finished pipeline with an independent read-only provider", () => {
    const task = teamTask("staged", "awaiting_review", {
      assignee: SOL,
      planned: { topology: "pipeline", stages: [draft, polish] },
      pipeline: {
        currentStageIndex: 2,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft outline",
            threadId: "th-1",
            assignee: SOL,
            result: { summary: "draft", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        worktreePath: "/work/staged",
        baseRef: "abc123",
      },
    });
    const input = schedulerInput([task], { options: { reviewersPerTask: 1 } });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "staged",
        round: 1,
        reviewers: [{ ref: GEMINI, independent: true }],
      },
    ]);
  });

  it("prefers a reviewer provider that did not author an earlier stage", () => {
    const task = teamTask("staged", "awaiting_review", {
      assignee: SOL,
      planned: { topology: "pipeline", stages: [draft, polish] },
      pipeline: {
        currentStageIndex: 2,
        completedStages: [
          {
            stageId: "draft",
            title: "Draft outline",
            threadId: "th-1",
            assignee: GEMINI,
            result: { summary: "draft", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        worktreePath: "/work/staged",
        baseRef: "abc123",
      },
    });
    const input = schedulerInput([task], {
      options: {
        reviewersPerTask: 1,
        routing: routingTable({ reviewers: [GEMINI, OPUS] }),
      },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "staged",
        round: 1,
        reviewers: [{ ref: OPUS, independent: true }],
      },
    ]);
  });
});
describe("nextTeamActions: determinism (rule k)", () => {
  it("returns equal actions for equal input and leaves the input untouched", () => {
    const tasks = [
      teamTask("a", "reviewed", { reviewRound: 1, verdicts: [reviewVerdict("a", 1)] }),
      teamTask("b", "awaiting_review", { assignee: OPUS }),
      teamTask("c", "ready", { planned: { topology: "best_of_n", difficulty: "hard" } }),
    ];
    const input = schedulerInput(tasks);
    const before = structuredClone(input);
    const first = nextTeamActions(input);
    expect(nextTeamActions(input)).toEqual(first);
    expect(input).toEqual(before);
  });
});
