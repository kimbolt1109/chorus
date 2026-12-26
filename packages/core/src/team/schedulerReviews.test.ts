import { describe, expect, it } from "vitest";

import { nextTeamActions } from "./scheduler.js";
import {
  AGY,
  CLAUDE,
  CODEX,
  GEMINI,
  OPUS,
  routingTable,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "./team.fixtures.js";

describe("nextTeamActions: reviews (rule e)", () => {
  const awaiting = (id = "a") =>
    teamTask(id, "awaiting_review", { assignee: OPUS, reviewRound: 0 });

  it("starts a round with no reviewers when none are wanted, so the check still runs", () => {
    const input = schedulerInput([awaiting()], { options: { reviewersPerTask: 0 } });
    expect(nextTeamActions(input)).toEqual([
      { type: "start_reviews", taskId: "a", round: 1, reviewers: [] },
    ]);
  });

  it("passes a task whose round had no reviewers", () => {
    const task = teamTask("a", "reviewed", { assignee: OPUS, reviewRound: 1 });
    const input = schedulerInput([task], { options: { reviewersPerTask: 0 } });
    expect(nextTeamActions(input)).toEqual([{ type: "mark_task", taskId: "a", status: "passed" }]);
  });

  it("starts the next round with independent reviewers from other providers", () => {
    const task = teamTask("a", "awaiting_review", { assignee: OPUS, reviewRound: 1 });
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 2,
        reviewers: [
          { ref: SOL, independent: true },
          { ref: GEMINI, independent: true },
        ],
      },
    ]);
  });

  it("starts with the reviewers that are available when fewer than requested are", () => {
    const input = schedulerInput([awaiting()], {
      routing: { quota: { [AGY]: usage(AGY, 99) } },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: SOL, independent: true }],
      },
    ]);
  });

  it("escalates when every reviewer preference is out of quota or disabled", () => {
    const input = schedulerInput([awaiting()], {
      options: { routing: routingTable({ reviewers: [SOL, GEMINI] }) },
      routing: { quota: { [CODEX]: usage(CODEX, 95), [AGY]: usage(AGY, 100) } },
    });
    expect(nextTeamActions(input)).toEqual([
      { type: "mark_task", taskId: "a", status: "escalated", reason: "no reviewer with quota" },
    ]);
  });

  it("escalates when the only reviewer preference is the worker itself", () => {
    const input = schedulerInput([awaiting()], {
      options: { routing: routingTable({ reviewers: [OPUS] }) },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: "no read-only reviewer on a different provider",
      },
    ]);
  });

  it("waits when reviewers exist but all of them are busy", () => {
    const input = schedulerInput([awaiting()], {
      options: { maxParallel: 8, routing: routingTable({ reviewers: [SOL, GEMINI] }) },
      active: { reviewers: { [CODEX]: 2, [AGY]: 2 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("waits for the whole round when work is open and fewer slots are free than reviewers", () => {
    const input = schedulerInput([awaiting()], {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("starts no new task while a review round waits for slots", () => {
    const tasks = [awaiting("a"), teamTask("b", "ready", { planned: { area: ["src/b"] } })];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("starts a new task with the slots a review round leaves over", () => {
    const tasks = [awaiting("a"), teamTask("b", "ready", { planned: { area: ["src/b"] } })];
    const input = schedulerInput(tasks, { options: { maxParallel: 3 } });
    expect(nextTeamActions(input).map((action) => action.type)).toEqual([
      "start_reviews",
      "start_worker",
    ]);
  });

  it("still escalates a depleted ready task while a review round waits for slots", () => {
    const tasks = [
      awaiting("a"),
      teamTask("b", "ready", { planned: { difficulty: "hardest", area: ["src/b"] } }),
    ];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 2 },
      active: { workers: { [AGY]: 1 } },
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
    });
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "mark_task", taskId: "b", status: "escalated" }),
    ]);
  });

  it("starts with as many reviewers as slots when nothing else is active", () => {
    const input = schedulerInput([awaiting()], { options: { maxParallel: 1 } });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: SOL, independent: true }],
      },
    ]);
  });

  it("takes one slot per reviewer, so a second round that no longer fits waits", () => {
    const input = schedulerInput([awaiting("a"), awaiting("b")], { options: { maxParallel: 3 } });
    const actions = nextTeamActions(input);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "start_reviews", taskId: "a" });
  });

  it("escalates a task awaiting review that has no recorded worker", () => {
    const input = schedulerInput([teamTask("a", "awaiting_review")]);
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "mark_task", taskId: "a", status: "escalated" }),
    ]);
  });
});

describe("nextTeamActions: judges (rule f)", () => {
  const awaiting = teamTask("a", "awaiting_judge");

  it("starts the first available judge", () => {
    expect(nextTeamActions(schedulerInput([awaiting]))).toEqual([
      { type: "start_judge", taskId: "a", judge: OPUS },
    ]);
  });

  it("falls to the next judge when the first is busy", () => {
    const input = schedulerInput([awaiting], { active: { workers: { [CLAUDE]: 2 } } });
    expect(nextTeamActions(input)).toEqual([{ type: "start_judge", taskId: "a", judge: SOL }]);
  });

  it("waits when judges are only busy", () => {
    const input = schedulerInput([awaiting], {
      options: { maxParallel: 8 },
      active: { workers: { [CLAUDE]: 2, [CODEX]: 2 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("waits when no slot is free", () => {
    const input = schedulerInput([awaiting], {
      options: { maxParallel: 1 },
      active: { workers: { [AGY]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("escalates when every judge is out of quota or disabled", () => {
    const input = schedulerInput([awaiting], {
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 91), [CODEX]: usage(CODEX, 100) } },
    });
    expect(nextTeamActions(input)).toEqual([
      { type: "mark_task", taskId: "a", status: "escalated", reason: "no judge with quota" },
    ]);
  });
});
