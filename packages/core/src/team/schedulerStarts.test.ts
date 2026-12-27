import { describe, expect, it } from "vitest";

import type { PermissionMode } from "../provider/permissionModes.js";
import { nextTeamActions } from "./scheduler.js";
import type { SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  profile,
  routingContext,
  routingTable,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "./team.fixtures.js";
import type { TeamTask, TeamTaskStatus } from "./teamModel.js";
import type { PlannedTask } from "./teamPlan.js";

function workerStarts(actions: TeamAction[]) {
  return actions.flatMap((action) => (action.type === "start_worker" ? [action] : []));
}

function types(actions: TeamAction[]): string[] {
  return actions.map((action) => action.type);
}

function ready(id: string, planned: Partial<PlannedTask> = {}) {
  return teamTask(id, "ready", { planned });
}

describe("nextTeamActions: starting ready tasks (rule h)", () => {
  it("starts a solo task on the first available preference for its difficulty", () => {
    const input = schedulerInput([ready("a", { difficulty: "easy" })]);
    expect(nextTeamActions(input)).toEqual([
      { type: "start_worker", taskId: "a", assignee: GEMINI, variant: null },
    ]);
  });

  it("falls to the next preference when the first is out of quota", () => {
    const input = schedulerInput([ready("a", { difficulty: "easy" })], {
      routing: { quota: { [AGY]: usage(AGY, 95) } },
    });
    expect(workerStarts(nextTeamActions(input))[0]?.assignee).toEqual(SOL);
  });

  it("uses the routing list for the task kind and difficulty when configured", () => {
    const tasks = [
      ready("a", { kind: "docs", difficulty: "easy", area: ["docs"] }),
      ready("b", { kind: "implement", difficulty: "easy", area: ["src"] }),
    ];
    const input = schedulerInput(tasks, {
      options: { routing: routingTable({ byKind: { docs: { easy: [OPUS] } } }) },
    });
    expect(workerStarts(nextTeamActions(input)).map(({ assignee }) => assignee)).toEqual([
      OPUS,
      GEMINI,
    ]);
  });

  it("includes a manual assignment when the automatic preferences are out of quota", () => {
    const task = teamTask("a", "ready", { assignee: OPUS, planned: { difficulty: "easy" } });
    const input = schedulerInput([task], {
      options: { routing: routingTable({ easy: [GEMINI] }) },
      routing: { quota: { [AGY]: usage(AGY, 100) } },
    });
    expect(workerStarts(nextTeamActions(input))[0]?.assignee).toEqual(OPUS);
  });

  it("starts ready tasks in plan order while slots remain", () => {
    const tasks = [
      ready("a", { area: ["src/a"] }),
      ready("b", { area: ["src/b"] }),
      ready("c", { area: ["src/c"] }),
    ];
    const input = schedulerInput(tasks, { options: { maxParallel: 2 } });
    expect(workerStarts(nextTeamActions(input)).map((start) => start.taskId)).toEqual(["a", "b"]);
  });

  describe("area conflicts", () => {
    const blockers: TeamTaskStatus[] = [
      "running",
      "awaiting_judge",
      "judging",
      "awaiting_review",
      "in_review",
      "reviewed",
      "passed",
      "merging",
    ];

    it.each(blockers)("skips a task whose area overlaps a task that is %s", (status) => {
      const holder = teamTask("holder", status, {
        assignee: OPUS,
        planned: { area: ["src/core"] },
      });
      const input = schedulerInput([holder, ready("a", { area: ["src/core/index.ts"] })]);
      expect(workerStarts(nextTeamActions(input))).toEqual([]);
    });

    it.each<TeamTaskStatus>(["merged", "failed", "escalated", "pending"])(
      "does not treat a %s task as holding its area",
      (status) => {
        const other = teamTask("other", status, { planned: { area: ["src/core"] } });
        const input = schedulerInput([other, ready("a", { area: ["src/core"] })]);
        expect(workerStarts(nextTeamActions(input))).toHaveLength(1);
      },
    );

    describe("between two stages of a pipeline", () => {
      const stage = { title: "s", brief: "s", kind: "implement", difficulty: "medium" } as const;
      const record = {
        stageId: "s1",
        title: "s1",
        threadId: "thread-1",
        assignee: SOL,
        result: { summary: "", filesChanged: [], checks: [], openQuestions: [] },
        completedAt: "2026-12-06T00:00:00.000Z",
      };
      const underWay = (id: string) =>
        teamTask(id, "ready", {
          planned: {
            topology: "pipeline",
            area: ["src/a"],
            stages: ["s1", "s2"].map((stageId) => ({ ...stage, id: stageId })),
          },
          pipeline: {
            currentStageIndex: 1,
            completedStages: [record],
            worktreePath: "w",
            baseRef: "r",
          },
        });
      const fresh = teamTask("early", "ready", { planned: { area: ["src/a"] } });

      it("keeps the files for the next stage, also from a task that is earlier in the plan", () => {
        const actions = nextTeamActions(schedulerInput([fresh, underWay("late")]));
        expect(actions).toEqual([
          expect.objectContaining({ type: "start_pipeline_stage", taskId: "late" }),
        ]);
      });

      it("keeps the files while the next stage waits for a slot or an account", () => {
        const noSlot = { options: { maxParallel: 1 }, active: { judges: { [CLAUDE]: 1 } } };
        const busy = {
          options: { maxParallel: 8 },
          active: { judges: { [CODEX]: 2, [CLAUDE]: 2 } },
        };
        const cheap = { ...fresh, planned: { ...fresh.planned, difficulty: "easy" as const } };
        expect(nextTeamActions(schedulerInput([cheap, underWay("late")], noSlot))).toEqual([]);
        expect(nextTeamActions(schedulerInput([cheap, underWay("late")], busy))).toEqual([]);
      });

      it("lets the first of two pipelines on the same files go on, not neither", () => {
        const actions = nextTeamActions(schedulerInput([underWay("one"), underWay("two")]));
        expect(actions).toEqual([
          expect.objectContaining({ type: "start_pipeline_stage", taskId: "one" }),
        ]);
      });
    });

    it("matches areas by path prefix in either direction after normalising", () => {
      const holder = teamTask("holder", "running", { planned: { area: ["src\\core\\"] } });
      const input = schedulerInput([holder, ready("a", { area: ["./src"] })]);
      expect(workerStarts(nextTeamActions(input))).toEqual([]);
    });

    it("lets tasks with disjoint areas run together", () => {
      const holder = teamTask("holder", "running", { planned: { area: ["src/a"] } });
      const input = schedulerInput([holder, ready("b", { area: ["src/b"] })]);
      expect(workerStarts(nextTeamActions(input))).toHaveLength(1);
    });

    it("starts only one of two ready tasks that overlap each other", () => {
      const tasks = [ready("a", { area: ["src"] }), ready("b", { area: ["src/b.ts"] })];
      const starts = workerStarts(nextTeamActions(schedulerInput(tasks)));
      expect(starts.map((start) => start.taskId)).toEqual(["a"]);
    });

    it("keeps looking at later tasks after skipping a conflicting one", () => {
      const holder = teamTask("holder", "running", { planned: { area: ["src/a"] } });
      const tasks = [holder, ready("a", { area: ["src/a"] }), ready("b", { area: ["docs"] })];
      const starts = workerStarts(nextTeamActions(schedulerInput(tasks)));
      expect(starts.map((start) => start.taskId)).toEqual(["b"]);
    });
  });

  describe("topologies", () => {
    it("starts two attempts on different profiles for best_of_n by default", () => {
      const input = schedulerInput([ready("a", { topology: "best_of_n", difficulty: "hard" })]);
      expect(nextTeamActions(input)).toEqual([
        {
          type: "start_worker",
          taskId: "a",
          assignee: OPUS,
          variant: { index: 0, of: 2, mode: "attempt" },
        },
        {
          type: "start_worker",
          taskId: "a",
          assignee: SOL,
          variant: { index: 1, of: 2, mode: "attempt" },
        },
      ]);
    });

    it("starts n attempts on n different profiles when they exist", () => {
      const input = schedulerInput(
        [ready("a", { topology: "best_of_n", difficulty: "hard", n: 3 })],
        { options: { routing: routingTable({ hard: [OPUS, SOL, GEMINI] }) } },
      );
      const starts = workerStarts(nextTeamActions(input));
      expect(starts.map((start) => start.assignee.profileId)).toEqual([CLAUDE, CODEX, AGY]);
      expect(starts.map((start) => start.variant)).toEqual([
        { index: 0, of: 3, mode: "attempt" },
        { index: 1, of: 3, mode: "attempt" },
        { index: 2, of: 3, mode: "attempt" },
      ]);
    });

    it("reuses a profile for best_of_n when no other profile is available", () => {
      const input = schedulerInput([ready("a", { topology: "best_of_n", difficulty: "hardest" })]);
      const starts = workerStarts(nextTeamActions(input));
      expect(starts.map((start) => start.assignee)).toEqual([OPUS, OPUS]);
    });

    it("escalates a best_of_n whose preferences can never field two workers", () => {
      const input = schedulerInput([ready("a", { topology: "best_of_n", difficulty: "hardest" })], {
        routing: {
          profiles: [
            {
              profile: profile(CLAUDE, "claude", { maxConcurrentSessions: 1 }),
              capabilities: CAPABILITIES,
            },
          ],
        },
      });
      expect(nextTeamActions(input)).toEqual([
        {
          type: "mark_task",
          taskId: "a",
          status: "escalated",
          reason:
            "best_of_n needs at least 2 workers but at most 1 can run at once for hardest tasks",
        },
      ]);
    });

    it("starts best_of_n with as many attempts as the preferences can field when that is below n", () => {
      const input = schedulerInput(
        [ready("a", { topology: "best_of_n", difficulty: "hardest", n: 3 })],
        { options: { maxParallel: 4 } },
      );
      const starts = workerStarts(nextTeamActions(input));
      expect(starts.map((start) => start.variant)).toEqual([
        { index: 0, of: 2, mode: "attempt" },
        { index: 1, of: 2, mode: "attempt" },
      ]);
    });

    it("starts best_of_n with as many attempts as maxParallel allows when that is below n", () => {
      const input = schedulerInput(
        [ready("a", { topology: "best_of_n", difficulty: "hard", n: 3 })],
        {
          options: { maxParallel: 2 },
        },
      );
      const starts = workerStarts(nextTeamActions(input));
      expect(starts.map((start) => start.assignee)).toEqual([OPUS, SOL]);
      expect(starts.map((start) => start.variant?.of)).toEqual([2, 2]);
    });

    it("escalates a debate that maxParallel keeps from ever running two workers", () => {
      const input = schedulerInput([ready("a", { topology: "debate", difficulty: "hard" })], {
        options: { maxParallel: 1 },
      });
      expect(nextTeamActions(input)).toEqual([
        {
          type: "mark_task",
          taskId: "a",
          status: "escalated",
          reason: "debate needs at least 2 workers but at most 1 can run at once for hard tasks",
        },
      ]);
    });

    it("still starts the later tasks after escalating one that can never be staffed", () => {
      const tasks = [
        ready("a", { topology: "debate", difficulty: "hard", area: ["src/a"] }),
        ready("b", { difficulty: "easy", area: ["src/b"] }),
      ];
      const input = schedulerInput(tasks, { options: { maxParallel: 1 } });
      expect(types(nextTeamActions(input))).toEqual(["mark_task", "start_worker"]);
    });

    it("starts two proposal workers for a debate", () => {
      const input = schedulerInput([ready("a", { topology: "debate", difficulty: "hard" })]);
      expect(nextTeamActions(input)).toEqual([
        {
          type: "start_worker",
          taskId: "a",
          assignee: OPUS,
          variant: { index: 0, of: 2, mode: "proposal" },
        },
        {
          type: "start_worker",
          taskId: "a",
          assignee: SOL,
          variant: { index: 1, of: 2, mode: "proposal" },
        },
      ]);
    });

    it("ignores n for a solo task", () => {
      const input = schedulerInput([ready("a", { topology: "solo", n: 4 })]);
      expect(workerStarts(nextTeamActions(input))).toHaveLength(1);
    });
  });

  describe("slots", () => {
    it("needs as many free slots as the task has workers", () => {
      const input = schedulerInput([ready("a", { topology: "best_of_n", difficulty: "hard" })], {
        options: { maxParallel: 3 },
        active: { workers: { [AGY]: 2 } },
      });
      expect(nextTeamActions(input)).toEqual([]);
    });

    it("stops starting new tasks once one does not fit", () => {
      const tasks = [
        ready("big", { topology: "best_of_n", difficulty: "hard", area: ["src/big"] }),
        ready("small", { area: ["src/small"] }),
      ];
      const input = schedulerInput(tasks, {
        options: { maxParallel: 3 },
        active: { workers: { [AGY]: 2 } },
      });
      expect(nextTeamActions(input)).toEqual([]);
    });

    it("does not let a later task take the last slot when a multi-worker task is waiting on busy profiles", () => {
      const tasks = [
        ready("big", { topology: "best_of_n", difficulty: "hardest", area: ["src/big"] }),
        ready("small", { difficulty: "easy", area: ["src/small"] }),
      ];
      const input = schedulerInput(tasks, {
        options: { maxParallel: 3 },
        active: { workers: { [CLAUDE]: 2 } },
      });
      expect(nextTeamActions(input)).toEqual([]);
    });

    it("escalates a ready task whose preferences are all depleted even when no slot is free", () => {
      const input = schedulerInput([ready("a", { difficulty: "hardest" })], {
        options: { maxParallel: 1 },
        active: { workers: { [AGY]: 1 } },
        routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
      });
      expect(nextTeamActions(input)).toEqual([
        expect.objectContaining({ type: "mark_task", taskId: "a", status: "escalated" }),
      ]);
    });

    it("escalates a depleted ready task that sits behind one that does not fit", () => {
      const tasks = [
        ready("big", { topology: "best_of_n", difficulty: "medium", area: ["src/big"] }),
        ready("dead", { difficulty: "hardest", area: ["src/dead"] }),
      ];
      const input = schedulerInput(tasks, {
        options: { maxParallel: 2 },
        active: { workers: { [AGY]: 1 } },
        routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
      });
      expect(nextTeamActions(input)).toEqual([
        expect.objectContaining({ type: "mark_task", taskId: "dead", status: "escalated" }),
      ]);
    });

    it("takes every worker of a multi-worker task from the free slots", () => {
      const tasks = [
        ready("big", { topology: "best_of_n", difficulty: "hard", area: ["src/big"] }),
        ready("small", { area: ["src/small"] }),
      ];
      const input = schedulerInput(tasks, { options: { maxParallel: 3 } });
      expect(workerStarts(nextTeamActions(input)).map((start) => start.taskId)).toEqual([
        "big",
        "big",
        "small",
      ]);
    });
  });

  describe("when memory allows fewer sessions than the run's limit", () => {
    const attempts = (n: number) =>
      teamTask("a", "ready", { planned: { topology: "best_of_n", n } });
    const debate = teamTask("a", "ready", { planned: { topology: "debate" } });
    const short = (slotLimit: number, active: Partial<SchedulerInput["active"]> = {}) => ({
      options: { maxParallel: 3 },
      slotLimit,
      active,
    });

    it.each([
      ["best_of_n", attempts(3), "attempt"],
      ["debate", debate, "proposal"],
    ] as const)("runs a %s one worker after another on a single slot", (_, task, mode) => {
      const later = teamTask("b", "ready", { planned: { area: ["src/b"] } });
      expect(nextTeamActions(schedulerInput([task, later], short(1)))).toEqual([
        {
          type: "start_worker",
          taskId: "a",
          assignee: SOL,
          variant: { index: 0, of: 2, mode },
          oneAtATime: true,
        },
        {
          type: "start_worker",
          taskId: "a",
          assignee: OPUS,
          variant: { index: 1, of: 2, mode },
          oneAtATime: true,
        },
      ]);
    });

    it("waits for the open session before it starts a multi-worker task on a single slot", () => {
      const later = teamTask("b", "ready", { planned: { area: ["src/b"] } });
      const input = schedulerInput([debate, later], short(2, { workers: { [AGY]: 1 } }));
      expect(nextTeamActions(input)).toEqual([]);
    });

    it("starts as many attempts at once as memory allows when nothing is open", () => {
      const actions = nextTeamActions(schedulerInput([attempts(3)], short(2)));
      expect(actions.map((action) => action.type === "start_worker" && action.variant)).toEqual([
        { index: 0, of: 2, mode: "attempt" },
        { index: 1, of: 2, mode: "attempt" },
      ]);
      expect(actions.some((action) => "oneAtATime" in action)).toBe(false);
    });
  });

  describe("no assignee available", () => {
    it("escalates when every preference for the difficulty is out of quota", () => {
      const input = schedulerInput([ready("a", { difficulty: "hardest" })], {
        routing: { quota: { [CLAUDE]: usage(CLAUDE, 90) } },
      });
      expect(nextTeamActions(input)).toEqual([
        {
          type: "mark_task",
          taskId: "a",
          status: "escalated",
          reason: "no provider with quota for hardest tasks",
          code: "no_quota",
        },
      ]);
    });

    it("escalates when every preference's profile is disabled or missing", () => {
      const input = schedulerInput([ready("a", { difficulty: "hardest" })], {
        routing: {
          profiles: [
            { profile: profile(CLAUDE, "claude", { enabled: false }), capabilities: CAPABILITIES },
          ],
        },
      });
      expect(types(nextTeamActions(input))).toEqual(["mark_task"]);
    });

    it("waits when the preferences are merely busy", () => {
      const input = schedulerInput([ready("a", { difficulty: "hardest" })], {
        options: { maxParallel: 8 },
        active: { workers: { [CLAUDE]: 2 } },
      });
      expect(nextTeamActions(input)).toEqual([]);
    });

    it("still starts a later task whose preferences have room", () => {
      const tasks = [
        ready("a", { difficulty: "hardest", area: ["src/a"] }),
        ready("b", { difficulty: "medium", area: ["src/b"] }),
      ];
      const input = schedulerInput(tasks, {
        options: { maxParallel: 8 },
        active: { workers: { [CLAUDE]: 2 } },
      });
      expect(workerStarts(nextTeamActions(input)).map((start) => start.taskId)).toEqual(["b"]);
    });
  });
});

describe("nextTeamActions: reserving capacity (rule i)", () => {
  const singleSessionClaude = routingContext({
    profiles: [
      {
        profile: profile(CLAUDE, "claude", { maxConcurrentSessions: 1 }),
        capabilities: CAPABILITIES,
      },
      { profile: profile(CODEX, "codex"), capabilities: CAPABILITIES },
    ],
  });

  it("does not hand one profile more sessions than it allows within a call", () => {
    const tasks = [
      ready("a", { difficulty: "hardest", area: ["src/a"] }),
      ready("b", { difficulty: "hardest", area: ["src/b"] }),
    ];
    const input = schedulerInput(tasks, { routing: singleSessionClaude });
    expect(workerStarts(nextTeamActions(input)).map((start) => start.taskId)).toEqual(["a"]);
  });

  it("moves the next task to another preference once the first profile is reserved", () => {
    const tasks = [
      ready("a", { difficulty: "hard", area: ["src/a"] }),
      ready("b", { difficulty: "hard", area: ["src/b"] }),
    ];
    const input = schedulerInput(tasks, { routing: singleSessionClaude });
    expect(workerStarts(nextTeamActions(input)).map((start) => start.assignee)).toEqual([
      OPUS,
      SOL,
    ]);
  });

  it("counts reviewers started in the same call against worker capacity", () => {
    const tasks = [
      teamTask("review-me", "awaiting_review", { assignee: SOL }),
      ready("a", { difficulty: "hardest" }),
    ];
    const input = schedulerInput(tasks, {
      options: { routing: routingTable({ reviewers: [OPUS, GEMINI] }) },
      routing: singleSessionClaude,
    });
    const actions = nextTeamActions(input);
    expect(types(actions)).toEqual(["start_reviews"]);
  });

  it("counts a judge started in the same call against worker capacity", () => {
    const tasks = [teamTask("judge-me", "awaiting_judge"), ready("a", { difficulty: "hardest" })];
    const input = schedulerInput(tasks, { routing: singleSessionClaude });
    expect(types(nextTeamActions(input))).toEqual(["start_judge"]);
  });

  it("leaves the caller's routing context unchanged", () => {
    const input = schedulerInput([ready("a")]);
    nextTeamActions(input);
    expect(input.routing.activeSessions).toEqual({});
  });
});

describe("nextTeamActions: agents without the permission mode a worker starts in", () => {
  const only = (id: string, ...permissionModes: PermissionMode[]) => ({
    profile: profile(id, "acp"),
    capabilities: { ...CAPABILITIES, permissionModes },
  });
  const others = routingContext().profiles.filter((entry) => entry.profile.id !== AGY);
  const inMode = (
    task: TeamTask,
    workerMode: PermissionMode,
    agy = only(AGY, "full"),
    routing = routingTable(),
  ) =>
    nextTeamActions(
      schedulerInput([task], {
        options: { routing },
        routing: { workerMode, profiles: [...others, agy] },
      }),
    );

  it("gives the task to the next agent of the list, also when it was the task's own", () => {
    const easy = { difficulty: "easy" as const };
    expect(workerStarts(inMode(ready("a", easy), "full"))[0]?.assignee).toEqual(GEMINI);
    expect(workerStarts(inMode(ready("a", easy), "edits"))[0]?.assignee).toEqual(SOL);
    const own = teamTask("a", "ready", { assignee: GEMINI, planned: { difficulty: "hard" } });
    expect(workerStarts(inMode(own, "edits"))[0]?.assignee).toEqual(OPUS);
  });

  it("gives a pipeline stage to the next agent of the list", () => {
    const stage = {
      id: "s1",
      title: "One",
      kind: "implement" as const,
      difficulty: "easy" as const,
    };
    const task = ready("a", { topology: "pipeline", stages: [{ ...stage, brief: "Do it." }] });
    expect(inMode(task, "edits")).toMatchObject([{ type: "start_pipeline_stage", assignee: SOL }]);
  });

  it("asks for read-only work in a debate's proposals, whatever the project's mode", () => {
    const debate = ready("a", { topology: "debate", difficulty: "easy" });
    const routing = routingTable({ easy: [GEMINI, SOL, OPUS] });
    const starts = (...modes: PermissionMode[]) =>
      workerStarts(inMode(debate, "full", only(AGY, ...modes), routing)).map((a) => a.assignee);
    expect(starts("full")).toEqual([SOL, OPUS]);
    expect(starts("plan")).toEqual([GEMINI, SOL]);
  });

  it("escalates with the reason when no agent of the list has the mode", () => {
    const routing = routingTable({ easy: [GEMINI] });
    const task = ready("a", { difficulty: "easy" });
    expect(inMode(task, "edits", only(AGY, "full"), routing)).toEqual([
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: 'no agent for easy tasks has the permission mode "edits"',
      },
    ]);
  });

  it("still lets an agent review that can only read there", () => {
    const task = teamTask("a", "awaiting_review", { assignee: SOL });
    const actions = inMode(task, "edits", only(AGY, "plan"), routingTable({ reviewers: [GEMINI] }));
    expect(actions).toMatchObject([{ type: "start_reviews", reviewers: [{ ref: GEMINI }] }]);
  });
});
