import { describe, expect, it } from "vitest";

import type { ModelRef } from "../provider/models.js";
import { nextTeamActions } from "./scheduler.js";
import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  GEMINI,
  modelRef,
  OPUS,
  profile,
  reviewVerdict,
  routingContext,
  routingTable,
  schedulerInput,
  SOL,
  teamTask,
  usage,
} from "./team.fixtures.js";

const FOURTH = modelRef("fourth", "large");
const fourAccounts = [
  ...routingContext().profiles,
  { profile: profile("fourth", "acp", { flavor: "opencode" }), capabilities: CAPABILITIES },
];
const threeReviewers = routingTable({ reviewers: [SOL, GEMINI, FOURTH] });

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
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: "no reviewer with quota",
        code: "no_quota",
      },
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

  it("opens a round with one free slot, and the other reviewer waits for its own", () => {
    const input = schedulerInput([awaiting()], {
      options: { maxParallel: 2 },
      active: { workers: { [CLAUDE]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: SOL, independent: true }],
        waiting: [{ ref: GEMINI, independent: true }],
      },
    ]);
  });

  it("waits for the whole round when the run could never seat it at once and work is open", () => {
    const input = schedulerInput([awaiting()], {
      options: { maxParallel: 2, reviewersPerTask: 3, routing: threeReviewers },
      active: { judges: { [CLAUDE]: 1 } },
      routing: { profiles: fourAccounts },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("gives a seat to a reviewer whose account is only busy, after those that can start", () => {
    const input = schedulerInput([awaiting()], {
      options: { maxParallel: 8 },
      active: { reviewers: { [CODEX]: 2 } },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: GEMINI, independent: true }],
        waiting: [{ ref: SOL, independent: true }],
      },
    ]);
  });

  it("opens one round at a time, because each begins with a check", () => {
    const tasks = [awaiting("a"), teamTask("b", "awaiting_review", { assignee: OPUS })];
    const opened = (checkingReview: boolean) =>
      nextTeamActions(
        schedulerInput(tasks, { options: { maxParallel: 8 }, active: { checkingReview } }),
      ).map((action) => action.type === "start_reviews" && action.taskId);
    expect(opened(false)).toEqual(["a"]);
    expect(opened(true)).toEqual([]);
  });

  it("asks only those who have not answered when a round is taken up again", () => {
    const answered = [reviewVerdict("a", 1, { reviewer: SOL })];
    const task = { ...awaiting(), verdicts: answered };
    expect(nextTeamActions(schedulerInput([task]))).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: GEMINI, independent: true }],
      },
    ]);
  });

  it("takes a round up without reviewers when nobody else can be asked", () => {
    const answered = [reviewVerdict("a", 1, { reviewer: SOL })];
    const task = { ...awaiting(), verdicts: answered };
    const input = schedulerInput([task], {
      options: { routing: routingTable({ reviewers: [SOL] }) },
    });
    expect(nextTeamActions(input)).toEqual([
      { type: "start_reviews", taskId: "a", round: 1, reviewers: [] },
    ]);
  });

  it("starts no new task while a review round waits for slots", () => {
    const tasks = [awaiting("a"), teamTask("b", "ready", { planned: { area: ["src/b"] } })];
    const input = schedulerInput(tasks, {
      options: { maxParallel: 3, reviewersPerTask: 3, routing: threeReviewers },
      active: { workers: { [CLAUDE]: 1 } },
      routing: { profiles: fourAccounts },
      slotLimit: 2,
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
      options: { maxParallel: 1 },
      active: { workers: { [AGY]: 1 } },
      routing: { quota: { [CLAUDE]: usage(CLAUDE, 95) } },
    });
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "mark_task", taskId: "b", status: "escalated" }),
    ]);
  });

  it("starts with as many reviewers as slots when nothing else is active, and the rest wait", () => {
    const input = schedulerInput([awaiting()], { options: { maxParallel: 1 } });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "start_reviews",
        taskId: "a",
        round: 1,
        reviewers: [{ ref: SOL, independent: true }],
        waiting: [{ ref: GEMINI, independent: true }],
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

describe("nextTeamActions: seats of an open round", () => {
  const seat = (ref: ModelRef, seated: boolean) => ({ ref, independent: true, seated });
  const inReview = (...seats: ReturnType<typeof seat>[]) =>
    teamTask("a", "in_review", {
      assignee: OPUS,
      reviewRound: 1,
      reviewPanel: { round: 1, seats },
    });
  const halfSeated = inReview(seat(SOL, true), seat(GEMINI, false));
  const ready = teamTask("b", "ready", { planned: { area: ["src/b"] } });

  it("go to waiting reviewers before a new round or a new task gets the slot", () => {
    const input = schedulerInput(
      [halfSeated, teamTask("c", "awaiting_review", { assignee: OPUS }), ready],
      { options: { maxParallel: 2 }, active: { reviewers: { [CODEX]: 1 } } },
    );
    expect(nextTeamActions(input)).toEqual([
      {
        type: "seat_reviewers",
        taskId: "a",
        reviewers: [{ ref: GEMINI, independent: true }],
        waiting: [],
      },
    ]);
  });

  it("stay empty without a free slot", () => {
    const input = schedulerInput([halfSeated, ready], {
      options: { maxParallel: 1 },
      active: { reviewers: { [CODEX]: 1 } },
    });
    expect(nextTeamActions(input)).toEqual([]);
  });

  it("do not hold back a new task when only the reviewer's account is busy", () => {
    const input = schedulerInput([halfSeated, ready], {
      options: { maxParallel: 8 },
      active: { reviewers: { [CODEX]: 1 } },
      routing: { activeSessions: { [CODEX]: 1, [AGY]: 2 } },
    });
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "start_worker", taskId: "b" }),
    ]);
  });

  it("go to someone else when a waiting reviewer has run out of quota", () => {
    const input = schedulerInput([halfSeated], {
      active: { reviewers: { [CODEX]: 1 } },
      options: { routing: threeReviewers },
      routing: { profiles: fourAccounts, quota: { [AGY]: usage(AGY, 99) } },
    });
    expect(nextTeamActions(input)).toEqual([
      {
        type: "seat_reviewers",
        taskId: "a",
        reviewers: [{ ref: FOURTH, independent: true }],
        waiting: [],
      },
    ]);
  });

  it("are given up when a waiting reviewer cannot be replaced, and never seat a model twice", () => {
    const input = schedulerInput([halfSeated], {
      active: { reviewers: { [CODEX]: 1 } },
      routing: { quota: { [AGY]: usage(AGY, 99) } },
    });
    expect(nextTeamActions(input)).toEqual([
      { type: "seat_reviewers", taskId: "a", reviewers: [], waiting: [] },
    ]);
  });

  it("say so when a provider that wrote part of the branch takes one", () => {
    const task = { ...halfSeated, branchAuthors: [CLAUDE, CODEX, AGY] };
    const input = schedulerInput([task], { active: { reviewers: { [CODEX]: 1 } } });
    expect(nextTeamActions(input)).toEqual([
      expect.objectContaining({ type: "seat_reviewers", sharedAuthorship: true }),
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
      {
        type: "mark_task",
        taskId: "a",
        status: "escalated",
        reason: "no judge with quota",
        code: "no_quota",
      },
    ]);
  });
});
