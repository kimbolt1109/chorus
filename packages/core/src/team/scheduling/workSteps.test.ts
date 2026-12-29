import { describe, expect, it } from "vitest";

import {
  AGY,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  profile,
  CAPABILITIES,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "../team.fixtures.js";
import type { TeamTask } from "../teamModel.js";
import { createSessionBudget } from "./sessionBudget.js";
import { resolvePendingTask, startJudge, startReadyTasks } from "./workSteps.js";

function byPlannedId(tasks: TeamTask[]): Map<string, TeamTask> {
  return new Map(tasks.map((task) => [task.planned.id, task]));
}

describe("resolvePendingTask", () => {
  it("returns mark_task ready when all dependencies are merged", () => {
    const dependency = teamTask("a", "merged");
    const task = teamTask("b", "pending", { planned: { dependsOn: ["a"] } });
    expect(resolvePendingTask(task, byPlannedId([dependency, task]))).toEqual({
      type: "mark_task",
      taskId: "b",
      status: "ready",
    });
  });

  it("returns mark_task skipped naming the failed dependency", () => {
    const dependency = teamTask("a", "failed");
    const task = teamTask("b", "pending", { planned: { dependsOn: ["a"] } });
    expect(resolvePendingTask(task, byPlannedId([dependency, task]))).toEqual({
      type: "mark_task",
      taskId: "b",
      status: "skipped",
      reason: "dependency a failed",
    });
  });

  it("returns null while a dependency is unfinished", () => {
    const running = teamTask("a", "running");
    const task = teamTask("b", "pending", { planned: { dependsOn: ["a"] } });
    expect(resolvePendingTask(task, byPlannedId([running, task]))).toBeNull();
  });

  it("returns mark_task escalated naming a dependency the plan does not contain", () => {
    const task = teamTask("c", "pending", { planned: { dependsOn: ["missing"] } });
    expect(resolvePendingTask(task, byPlannedId([task]))).toEqual({
      type: "mark_task",
      taskId: "c",
      status: "escalated",
      reason: "dependency missing missing",
    });
  });

  it("returns mark_task skipped when one dependency failed and another is missing", () => {
    const failed = teamTask("a", "failed");
    const task = teamTask("c", "pending", { planned: { dependsOn: ["gone", "a"] } });
    expect(resolvePendingTask(task, byPlannedId([failed, task]))).toMatchObject({
      status: "skipped",
      reason: "dependency a failed",
    });
  });
});

describe("startJudge", () => {
  it("returns start_judge and reserves a slot", () => {
    const task = teamTask("a", "awaiting_judge");
    const input = schedulerInput([task]);
    const budget = createSessionBudget(input, [task]);
    expect(startJudge(task, input.run, budget)).toEqual({
      type: "start_judge",
      taskId: "a",
      judge: OPUS,
    });
    expect(budget.freeSlots).toBe(3);
    expect(budget.routing.activeSessions[CLAUDE]).toBe(1);
  });

  const judgeFor = (authors: string[]) => {
    const task = { ...teamTask("a", "awaiting_judge"), candidateProfileIds: authors };
    const input = schedulerInput([task]);
    return startJudge(task, input.run, createSessionBudget(input, [task]));
  };

  it("prefers a judge whose provider wrote no candidate", () => {
    expect(judgeFor([CLAUDE])).toMatchObject({ judge: SOL });
    expect(judgeFor([CODEX])).toMatchObject({ judge: OPUS });
  });

  it("still judges when every judge's provider wrote a candidate", () => {
    expect(judgeFor([CLAUDE, CODEX])).toMatchObject({ judge: OPUS });
  });

  it("returns mark_task escalated when no judge can ever serve", () => {
    const task = teamTask("a", "awaiting_judge");
    const input = schedulerInput([task], {
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 99), [CODEX]: usage(CODEX, 99) } },
    });
    const budget = createSessionBudget(input, [task]);
    expect(startJudge(task, input.run, budget)).toMatchObject({
      type: "mark_task",
      status: "escalated",
    });
  });
});

describe("startReadyTasks", () => {
  it("returns start_worker actions and records the area as held", () => {
    const task = teamTask("a", "ready", { planned: { area: ["src/a"], difficulty: "easy" } });
    const input = schedulerInput([task]);
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      { type: "start_worker", taskId: "a", assignee: GEMINI, variant: null },
    ]);
    expect(budget.heldAreas).toEqual([["src/a"]]);
    expect(budget.freeSlots).toBe(3);
  });

  it("returns nothing when no slot is free", () => {
    const task = teamTask("a", "ready");
    const input = schedulerInput([task], {
      options: { maxParallel: 1 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([]);
  });

  it("returns an escalation when every preference is out of quota", () => {
    const task = teamTask("a", "ready", { planned: { difficulty: "hardest" } });
    const input = schedulerInput([task], { routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } } });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: "no provider with quota for hardest tasks",
        code: "no_quota",
      },
    ]);
  });

  it("puts debate proposals on different profiles", () => {
    const task = teamTask("a", "ready", { planned: { topology: "debate", difficulty: "medium" } });
    const input = schedulerInput([task]);
    const budget = createSessionBudget(input, [task]);
    const assignees = startReadyTasks([task], input.run, budget).flatMap((action) =>
      action.type === "start_worker" ? [action.assignee] : [],
    );
    expect(assignees).toEqual([SOL, OPUS]);
  });

  it("returns an escalation for a depleted task even when no slot is free", () => {
    const task = teamTask("a", "ready", { planned: { difficulty: "hardest" } });
    const input = schedulerInput([task], {
      options: { maxParallel: 1 },
      active: { workers: { [CODEX]: 1 } },
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
    });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      expect.objectContaining({ type: "mark_task", taskId: "a", status: "escalated" }),
    ]);
  });

  it("returns an escalation for a depleted task after one that did not fit", () => {
    const tasks = [
      teamTask("big", "ready", {
        planned: { topology: "best_of_n", difficulty: "hard", area: ["src/big"] },
      }),
      teamTask("dead", "ready", { planned: { difficulty: "hardest", area: ["src/dead"] } }),
    ];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 2 },
      active: { workers: { [AGY]: 1 } },
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
    });
    const budget = createSessionBudget(input, tasks);
    expect(startReadyTasks(tasks, input.run, budget)).toEqual([
      expect.objectContaining({ type: "mark_task", taskId: "dead", status: "escalated" }),
    ]);
  });

  it("returns nothing for later tasks once a multi-worker task does not fit, even if its profiles are busy", () => {
    const tasks = [
      teamTask("big", "ready", {
        planned: { topology: "best_of_n", difficulty: "hardest", area: ["src/big"] },
      }),
      teamTask("small", "ready", { planned: { difficulty: "easy", area: ["src/small"] } }),
    ];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 3 },
      active: { workers: { [CLAUDE]: 2 } },
    });
    const budget = createSessionBudget(input, tasks);
    expect(startReadyTasks(tasks, input.run, budget)).toEqual([]);
  });

  it("returns workers sized to what the preferences can field when best_of_n asks for more", () => {
    const task = teamTask("a", "ready", {
      planned: { topology: "best_of_n", difficulty: "hardest", n: 4 },
    });
    const input = schedulerInput([task], { options: { maxParallel: 4 } });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      {
        type: "start_worker",
        taskId: "a",
        assignee: OPUS,
        variant: { index: 0, of: 2, mode: "attempt" },
      },
      {
        type: "start_worker",
        taskId: "a",
        assignee: OPUS,
        variant: { index: 1, of: 2, mode: "attempt" },
      },
    ]);
  });

  it("returns workers sized to maxParallel when best_of_n asks for more than can run at once", () => {
    const task = teamTask("a", "ready", {
      planned: { topology: "best_of_n", difficulty: "hard", n: 3 },
    });
    const input = schedulerInput([task], { options: { maxParallel: 2 } });
    const budget = createSessionBudget(input, [task]);
    const starts = startReadyTasks([task], input.run, budget);
    expect(starts.map((action) => action.type)).toEqual(["start_worker", "start_worker"]);
    expect(
      starts.map((action) => (action.type === "start_worker" ? action.variant?.of : null)),
    ).toEqual([2, 2]);
  });

  it("returns an escalation naming the shortfall when a debate can never get two workers", () => {
    const task = teamTask("a", "ready", { planned: { topology: "debate", difficulty: "hard" } });
    const input = schedulerInput([task], { options: { maxParallel: 1 } });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: "debate needs at least 2 workers but at most 1 can run at once for hard tasks",
      },
    ]);
  });

  it("returns an escalation when the only usable profile allows a single session", () => {
    const task = teamTask("a", "ready", {
      planned: { topology: "best_of_n", difficulty: "hardest" },
    });
    const input = schedulerInput([task], {
      routing: {
        profiles: [
          {
            profile: profile(CLAUDE, "claude", { maxConcurrentSessions: 1 }),
            capabilities: CAPABILITIES,
          },
        ],
      },
    });
    const budget = createSessionBudget(input, [task]);
    expect(startReadyTasks([task], input.run, budget)).toEqual([
      expect.objectContaining({ type: "mark_task", status: "escalated" }),
    ]);
  });

  it("returns nothing for later tasks while a review round holds the free slots", () => {
    const task = teamTask("a", "ready");
    const input = schedulerInput([task]);
    const budget = createSessionBudget(input, [task]);
    budget.reviewWaitingForSlots = true;
    expect(startReadyTasks([task], input.run, budget)).toEqual([]);
  });
});
