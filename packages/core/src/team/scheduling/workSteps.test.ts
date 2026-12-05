import { describe, expect, it } from "vitest";

import {
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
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

  it("returns null while a dependency is unfinished or unknown", () => {
    const running = teamTask("a", "running");
    const task = teamTask("b", "pending", { planned: { dependsOn: ["a"] } });
    const orphan = teamTask("c", "pending", { planned: { dependsOn: ["missing"] } });
    const index = byPlannedId([running, task, orphan]);
    expect(resolvePendingTask(task, index)).toBeNull();
    expect(resolvePendingTask(orphan, index)).toBeNull();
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
});
