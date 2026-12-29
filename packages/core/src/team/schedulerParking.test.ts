import { describe, expect, it } from "vitest";

import { nextTeamActions } from "./scheduler.js";
import {
  CLAUDE,
  CODEX,
  AGY,
  GEMINI,
  NOW,
  OPUS,
  reviewVerdict,
  routingTable,
  schedulerInput,
  type SchedulerOverrides,
  SOL,
  type TaskOverrides,
  teamTask,
  usage,
  usageUntil,
} from "./team.fixtures.js";
import type { TeamTask, TeamTaskStatus } from "./teamModel.js";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const full = (profileId: string, hours: number | null) => ({
  [profileId]: usageUntil(profileId, { used: 100, hours }),
});
const ALL_FULL = { ...full(CLAUDE, 2), ...full(CODEX, 3), ...full(AGY, 4) };
const CLAUDE_OPENS = {
  type: "park_task",
  taskId: "a",
  profileId: CLAUDE,
  opensAt: NOW + 2 * HOUR,
  until: NOW + 2 * HOUR + MINUTE,
  canStartAnyway: false,
};

function parkedFor(hours: number): Pick<TeamTask, "parked" | "parkCount"> {
  const at = new Date(NOW + hours * HOUR).toISOString();
  const parked = { until: at, opensAt: at, profileId: CLAUDE, canStartAnyway: false };
  return { parked, parkCount: 1 };
}

function act(status: TeamTaskStatus, task: TaskOverrides, overrides: SchedulerOverrides = {}) {
  return nextTeamActions(schedulerInput([teamTask("a", status, task)], overrides));
}

const REJECTED = {
  assignee: OPUS,
  reviewRound: 1,
  verdicts: [reviewVerdict("a", 1, { decision: "fail", score: 10 })],
} satisfies TaskOverrides;

describe("a task whose accounts have no quota", () => {
  const steps: Array<[string, TeamTaskStatus, TaskOverrides]> = [
    ["a worker", "ready", {}],
    ["two attempts", "ready", { planned: { topology: "best_of_n", n: 2 } }],
    ["a judge", "awaiting_judge", { planned: { topology: "best_of_n", n: 2 } }],
    [
      "a pipeline stage",
      "ready",
      {
        planned: {
          topology: "pipeline",
          stages: [{ id: "s", title: "s", brief: "b", kind: "implement", difficulty: "hard" }],
        },
      },
    ],
  ];

  it.each(steps)("waits for the first reset that is known: %s", (_, status, task) => {
    expect(act(status, task, { routing: { quota: ALL_FULL } })).toEqual([CLAUDE_OPENS]);
  });

  it("waits for a reviewer, and for the one of a round that nobody has answered", () => {
    const quota = { ...full(CODEX, 2), ...full(AGY, 4) };
    const codexOpens = { ...CLAUDE_OPENS, profileId: CODEX };
    const options = { reviewersPerTask: 1 };
    expect(act("awaiting_review", { assignee: OPUS }, { options, routing: { quota } })).toEqual([
      codexOpens,
    ]);
    const seats = [{ ref: SOL, independent: true, seated: false }];
    const waiting = { assignee: OPUS, reviewRound: 1, reviewPanel: { round: 1, seats } };
    expect(act("in_review", waiting, { options, routing: { quota } })).toEqual([codexOpens]);
  });

  it("waits for a reviewer who was cut off, although another one has answered", () => {
    const quota = { ...full(CODEX, 2), ...full(AGY, 4) };
    const seats = [
      { ref: GEMINI, independent: true, seated: true },
      { ref: SOL, independent: true, seated: false, isOwed: true },
    ];
    const round = {
      assignee: OPUS,
      reviewRound: 1,
      verdicts: [reviewVerdict("a", 1, { reviewer: GEMINI })],
      reviewPanel: { round: 1, seats },
    };
    const overrides = { options: { reviewersPerTask: 2 }, routing: { quota } };
    expect(act("in_review", round, overrides)).toMatchObject([
      { type: "park_task", profileId: CODEX },
    ]);
    const neverStarted = {
      ...round,
      reviewPanel: { round: 1, seats: [seats[0]!, { ...seats[1]!, isOwed: undefined }] },
    };
    expect(act("in_review", neverStarted, overrides)).toMatchObject([
      { type: "seat_reviewers", reviewers: [], waiting: [] },
    ]);
  });

  it("does not open its round again without the reviewer that it waits for", () => {
    const again = {
      assignee: OPUS,
      reviewRound: 0,
      verdicts: [reviewVerdict("a", 1, { reviewer: GEMINI })],
    };
    const overrides = { options: { reviewersPerTask: 2 }, routing: { quota: full(CODEX, 3) } };
    expect(act("awaiting_review", { ...again, ...parkedFor(3) }, overrides)).toEqual([]);
    expect(act("awaiting_review", again, overrides)).toMatchObject([
      { type: "start_reviews", reviewers: [] },
    ]);
  });

  it("waits again for that reviewer, or goes to the owner, when the wait changed nothing", () => {
    const woken = {
      assignee: OPUS,
      reviewRound: 0,
      verdicts: [reviewVerdict("a", 1, { reviewer: GEMINI })],
      ...parkedFor(-1),
    };
    const reviewers = [SOL, GEMINI];
    const options = { reviewersPerTask: 2, routing: routingTable({ reviewers }) };
    const waitsAgain = { ...CLAUDE_OPENS, profileId: CODEX };
    const closed = { options, routing: { quota: full(CODEX, 2) } };
    expect(act("awaiting_review", woken, closed)).toEqual([waitsAgain]);
    const unknown = { options, routing: { quota: full(CODEX, null) } };
    const needsOwner = { type: "mark_task", status: "escalated", code: "no_quota" };
    expect(act("awaiting_review", woken, unknown)).toMatchObject([needsOwner]);
    expect(act("awaiting_review", { ...woken, parkCount: 3 }, closed)).toMatchObject([needsOwner]);
    expect(act("awaiting_review", woken, { options })).toMatchObject([
      { type: "start_reviews", reviewers: [{ ref: SOL }] },
    ]);
  });

  it("does nothing while it waits, and goes on as soon as somebody can serve", () => {
    const quota = ALL_FULL;
    expect(act("ready", parkedFor(2), { routing: { quota } })).toEqual([]);
    const codexOpen = { ...ALL_FULL, [CODEX]: usage(CODEX, 10) };
    expect(act("ready", parkedFor(2), { routing: { quota: codexOpen } })).toMatchObject([
      { type: "start_worker", assignee: SOL },
    ]);
    const later = { quota, now: NOW + 2 * HOUR + MINUTE };
    expect(act("ready", parkedFor(2), { routing: later })).toMatchObject([
      { type: "start_worker", assignee: OPUS },
    ]);
  });

  it("goes to the owner when no reset is known, or after three waits in a row", () => {
    const code = "no_quota";
    const unknown = { [CLAUDE]: usage(CLAUDE, 100), [CODEX]: usage(CODEX, 100) };
    const routing = { quota: unknown };
    expect(act("ready", {}, { routing })).toMatchObject([{ status: "escalated", code }]);
    const worn = { ...parkedFor(-1), parkCount: 3 };
    expect(act("ready", worn, { routing: { quota: ALL_FULL } })).toMatchObject([
      { status: "escalated", code, reason: expect.stringContaining("3 times") },
    ]);
  });

  it("waits until enough accounts for two attempts are open", () => {
    const overrides: SchedulerOverrides = {
      options: { routing: routingTable({ medium: [OPUS, SOL] }) },
      routing: { quota: full(CLAUDE, 2), activeSessions: {} },
    };
    const input = schedulerInput(
      [teamTask("a", "ready", { planned: { topology: "best_of_n", n: 2 } })],
      overrides,
    );
    for (const { profile } of input.routing.profiles) profile.maxConcurrentSessions = 1;
    expect(nextTeamActions(input)).toEqual([CLAUDE_OPENS]);
  });

  it("may pass the run's own cutoff when the owner wants it, but not the provider's limit", () => {
    const at92 = { quota: { [CODEX]: usageUntil(CODEX, { used: 92, hours: 2 }) } };
    const options = { routing: routingTable({ medium: [SOL] }) };
    const run = { options, routing: at92 };
    expect(act("ready", {}, run)).toMatchObject([{ type: "park_task", canStartAnyway: true }]);
    expect(act("ready", { isPastCutoff: true }, run)).toMatchObject([{ type: "start_worker" }]);
    const spent = { options, routing: { quota: full(CODEX, 2) } };
    expect(act("ready", { isPastCutoff: true }, spent)).toMatchObject([{ type: "park_task" }]);
  });
});

describe("a worker that a usage limit cut off", () => {
  const debate = { planned: { topology: "debate" as const }, assignee: OPUS };
  const limits = [{ profileId: CLAUDE, model: OPUS.model, until: NOW + 2 * HOUR }];

  it("goes on alone on its account, also after a debate", () => {
    const cutOff = { ...debate, cutOffThreadId: "th-1" };
    expect(act("ready", cutOff)).toEqual([
      { type: "start_worker", taskId: "a", assignee: OPUS, variant: null },
    ]);
    expect(act("ready", cutOff, { routing: { limits } })).toEqual([CLAUDE_OPENS]);
  });

  it("gives a plain task to another account that is open", () => {
    const cutOff = { assignee: OPUS, cutOffThreadId: "th-1" };
    expect(act("ready", cutOff, { routing: { limits } })).toMatchObject([
      { type: "start_worker", assignee: SOL, variant: null },
    ]);
  });

  it("leaves what a debate decided to anybody who can start", () => {
    const decided = { ...debate, approach: "Do it in two steps" };
    expect(act("ready", decided, { routing: { limits } })).toMatchObject([
      { type: "start_worker", assignee: SOL, variant: null },
    ]);
  });

  it("is with its owner when nobody knows when the limit ends", () => {
    const unknown = [{ ...limits[0]!, until: null }];
    const routing = { limits: unknown, quota: { ...full(CODEX, null), ...full(AGY, null) } };
    expect(act("ready", { assignee: OPUS, cutOffThreadId: "th-1" }, { routing })).toMatchObject([
      { status: "escalated", code: "no_quota" },
    ]);
  });
});

describe("a task that waits for quota when Uriel has just started", () => {
  it("does not take an account whose quota is not read yet for an open one", () => {
    expect(act("ready", parkedFor(2), { routing: { quota: {} } })).toEqual([]);
    expect(act("reviewed", { ...REJECTED, ...parkedFor(2) }, { routing: { quota: {} } })).toEqual(
      [],
    );
    expect(act("ready", parkedFor(-1), { routing: { quota: {} } })).toMatchObject([
      { type: "start_worker" },
    ]);
  });
});

describe("the files of a task that waits for quota", () => {
  const area = ["src/a.ts"];

  it("are free for another task", () => {
    const waiting = teamTask("a", "awaiting_review", {
      assignee: OPUS,
      planned: { area },
      ...parkedFor(2),
    });
    const other = teamTask("b", "ready", { planned: { area } });
    const quota = { ...full(CODEX, 2), ...full(AGY, 4) };
    expect(nextTeamActions(schedulerInput([waiting, other], { routing: { quota } }))).toMatchObject(
      [{ type: "start_worker", taskId: "b", assignee: OPUS }],
    );
  });

  it("are taken again only when nobody else works in them", () => {
    const woken = teamTask("a", "awaiting_review", {
      assignee: OPUS,
      planned: { area },
      ...parkedFor(-1),
    });
    const busy = teamTask("b", "running", { assignee: SOL, planned: { area } });
    const next = teamTask("c", "ready", { planned: { area } });
    expect(nextTeamActions(schedulerInput([woken, busy]))).toEqual([]);
    expect(nextTeamActions(schedulerInput([woken, next]))).toMatchObject([
      { type: "start_reviews", taskId: "a" },
    ]);
  });
});

describe("the files of a pipeline between two stages", () => {
  it("are not taken by a task whose wait for quota is over", () => {
    const planned = { area: ["src/a.ts"] };
    const woken = teamTask("a", "awaiting_review", { assignee: OPUS, planned, ...parkedFor(-1) });
    const stages = ["s1", "s2"].map((id) => ({
      id,
      title: id,
      brief: "b",
      kind: "implement" as const,
      difficulty: "hard" as const,
    }));
    const between = teamTask("b", "ready", {
      attempts: 1,
      planned: { ...planned, topology: "pipeline", stages },
      pipeline: {
        currentStageIndex: 1,
        worktreePath: "w",
        baseRef: "r",
        completedStages: [
          {
            stageId: "s1",
            title: "s1",
            threadId: "t",
            assignee: SOL,
            result: { summary: "", filesChanged: [], checks: [], openQuestions: [] },
            completedAt: "",
          },
        ],
      },
    });
    expect(nextTeamActions(schedulerInput([woken, between]))).toMatchObject([
      { type: "start_pipeline_stage", taskId: "b" },
    ]);
  });
});

describe("the fix of a rejected task whose worker has no quota", () => {
  it("goes to another account that is open", () => {
    expect(act("reviewed", REJECTED, { routing: { quota: full(CLAUDE, 2) } })).toEqual([
      { type: "hand_over", taskId: "a" },
    ]);
  });

  it("waits when nobody else can take it, or the work is not one plain branch", () => {
    expect(act("reviewed", REJECTED, { routing: { quota: ALL_FULL } })).toEqual([CLAUDE_OPENS]);
    const attempts = { ...REJECTED, planned: { topology: "best_of_n" as const, n: 2 } };
    expect(act("reviewed", attempts, { routing: { quota: full(CLAUDE, 2) } })).toEqual([
      CLAUDE_OPENS,
    ]);
  });

  it("goes to the owner when its turn found the account closed and nobody knows until when", () => {
    const limits = [{ profileId: CLAUDE, model: OPUS.model, until: null }];
    const quota = { ...full(CODEX, null), ...full(AGY, null) };
    expect(act("reviewed", REJECTED, { routing: { limits, quota } })).toMatchObject([
      { status: "escalated", code: "no_quota" },
    ]);
    expect(act("reviewed", REJECTED, { routing: { limits } })).toMatchObject([
      { type: "hand_over" },
    ]);
  });

  it("does not go to an account that the run's own number keeps from starting it", () => {
    const at92 = { [CODEX]: usageUntil(CODEX, { used: 92, hours: 4 }) };
    const spent = { ...full(AGY, 4), ...at92 };
    const waits = { routing: { quota: { ...spent, ...full(CLAUDE, 2) } } };
    expect(act("reviewed", REJECTED, waits)).toEqual([CLAUDE_OPENS]);
    // Nobody knows when its own account opens, but the other one's time is known.
    const limits = [{ profileId: CLAUDE, model: OPUS.model, until: null }];
    expect(act("reviewed", REJECTED, { routing: { limits, quota: spent } })).toMatchObject([
      { type: "park_task", profileId: CODEX, opensAt: NOW + 4 * HOUR, canStartAnyway: true },
    ]);
  });

  it("is tried when no reset is known, and is not held back by the run's own cutoff", () => {
    const back = [{ type: "send_back", taskId: "a" }];
    const unknown = { routing: { quota: full(CLAUDE, null) } };
    expect(act("reviewed", REJECTED, unknown)).toMatchObject(back);
    const at92 = { [CLAUDE]: usageUntil(CLAUDE, { used: 92, hours: 2 }) };
    expect(act("reviewed", REJECTED, { routing: { quota: at92 } })).toMatchObject(back);
  });
});
