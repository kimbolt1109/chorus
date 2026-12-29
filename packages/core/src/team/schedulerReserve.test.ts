import { describe, expect, it } from "vitest";

import { nextTeamActions } from "./scheduler.js";
import {
  CLAUDE,
  modelRef,
  NOW,
  OPUS,
  reviewVerdict,
  routingTable,
  schedulerInput,
  type SchedulerOverrides,
  SOL,
  type TaskOverrides,
  teamTask,
  usageUntil,
} from "./team.fixtures.js";
import type { TeamTaskStatus } from "./teamModel.js";

const HOUR = 3_600_000;
const WEEK = { id: "seven_day", minutes: 10_080 };
const FIVE_HOURS = { id: "five_hour", minutes: 300 };
const [SONNET, HAIKU] = [modelRef(CLAUDE, "claude-sonnet"), modelRef(CLAUDE, "claude-haiku")];
const CLAUDE_OPUS = modelRef(CLAUDE, "claude-opus");

function act(
  quota: ReturnType<typeof usageUntil>,
  {
    status = "ready",
    task = {},
    by = [OPUS],
    ...rest
  }: { status?: TeamTaskStatus; task?: TaskOverrides; by?: (typeof OPUS)[] } & SchedulerOverrides,
) {
  const { routing, options, ...others } = rest;
  const table = routingTable({ easy: by, medium: by, hard: by, hardest: by });
  return nextTeamActions(
    schedulerInput([teamTask("a", status, task)], {
      ...others,
      options: { routing: table, usageReserve: "auto", ...options },
      routing: { quota: { [CLAUDE]: quota }, usageReserve: "auto", ...routing },
    }),
  );
}
const STARTS = [{ type: "start_worker", taskId: "a" }];
const PARKS = [{ type: "park_task", taskId: "a", profileId: CLAUDE, canStartAnyway: true }];

describe("a new task in a run that leaves some of each account to its owner", () => {
  it("starts at 91% of the week when that is over in six minutes", () => {
    expect(act(usageUntil(CLAUDE, { used: 91, hours: 0.1, ...WEEK }), {})).toMatchObject(STARTS);
  });

  it("waits at 89% with six days to go, until the line reaches it", () => {
    const actions = act(usageUntil(CLAUDE, { used: 89, hours: 144, ...WEEK }), {});
    // 98 - 35 * share is 89 when nine thirty-fifths of the week are left.
    const opensAt = NOW + (144 - (9 / 35) * 168) * HOUR;
    expect(actions).toMatchObject([{ ...PARKS[0], opensAt: expect.closeTo(opensAt, -2) }]);
  });

  it("starts when the window was reset five minutes ago, whatever the last reading says", () => {
    const old = usageUntil(CLAUDE, { used: 100, hours: -5 / 60, ...WEEK });
    expect(act(old, {})).toMatchObject(STARTS);
  });

  it("may use Sonnet and Haiku when only the week of Opus is nearly used up", () => {
    const quota = usageUntil(
      CLAUDE,
      { used: 20, hours: 80, ...WEEK },
      { used: 95, hours: 80, ...WEEK, id: "seven_day_opus", pool: "opus" },
    );
    expect(act(quota, { by: [CLAUDE_OPUS] })).toMatchObject(PARKS);
    for (const model of [SONNET, HAIKU]) {
      expect(act(quota, { by: [CLAUDE_OPUS, model] })).toMatchObject([
        { ...STARTS[0], assignee: model },
      ]);
    }
  });

  it("starts at 0% used, whatever number of sessions the account runs", () => {
    const quota = usageUntil(CLAUDE, { used: 0, hours: 5, ...FIVE_HOURS });
    const routing = { quota: { [CLAUDE]: quota }, activeSessions: { [CLAUDE]: 30 } };
    const profiles = schedulerInput([]).routing.profiles.map((entry) => ({
      ...entry,
      profile: { ...entry.profile, maxConcurrentSessions: 40 },
    }));
    expect(act(quota, { routing: { ...routing, profiles } })).toMatchObject(STARTS);
  });

  it("waits for a session to end when only those that run are in the way", () => {
    const quota = usageUntil(CLAUDE, { used: 84, hours: 2.5, ...FIVE_HOURS });
    expect(act(quota, {})).toMatchObject(STARTS);
    const beside = { quota: { [CLAUDE]: quota }, activeSessions: { [CLAUDE]: 1 } };
    expect(act(quota, { routing: beside })).toEqual([]);
  });

  it("waits until two attempts fit beside each other, with nobody else to make one of them", () => {
    const quota = usageUntil(CLAUDE, { used: 88, hours: 1, ...FIVE_HOURS });
    expect(act(quota, {})).toMatchObject(STARTS);
    const attempts: TaskOverrides = { planned: { topology: "best_of_n", n: 2 } };
    // 95 - 4 - 20 * share is 88 when three twentieths of the five hours are left.
    expect(act(quota, { task: attempts })).toMatchObject([
      { ...PARKS[0], opensAt: expect.closeTo(NOW + (1 - (3 / 20) * 5) * HOUR, -2) },
    ]);
  });

  it("keeps to the number beside it where no line can be drawn", () => {
    for (const window of [
      { hours: null, ...WEEK },
      { hours: 5, id: "monthly", minutes: 43_200 },
      { hours: 5, id: "other" },
    ]) {
      expect(act(usageUntil(CLAUDE, { used: 89, ...window }), {})).toMatchObject(STARTS);
      expect(act(usageUntil(CLAUDE, { used: 90, ...window }), {})).not.toMatchObject(STARTS);
    }
  });

  it("is started when its owner wants the account used anyway", () => {
    const quota = usageUntil(CLAUDE, { used: 97, hours: 144, ...WEEK });
    expect(act(quota, { task: { isPastCutoff: true } })).toMatchObject(STARTS);
  });
});

describe("work that has begun in such a run", () => {
  const at = (used: number) => usageUntil(CLAUDE, { used, hours: 144, ...WEEK });

  const PIPELINE = {
    topology: "pipeline" as const,
    stages: ["one", "two"].map((id) => ({
      id,
      title: id,
      brief: "b",
      kind: "implement" as const,
      difficulty: "easy" as const,
    })),
  };
  const STAGE_DONE = {
    stageId: "one",
    title: "one",
    threadId: "th-1",
    assignee: OPUS,
    result: { summary: "", filesChanged: [], checks: [], openQuestions: [] },
    completedAt: "",
  };
  const pipelineWith = (completedStages: (typeof STAGE_DONE)[]) => ({
    currentStageIndex: completedStages.length,
    worktreePath: "w",
    baseRef: "r",
    completedStages,
  });
  // As the server leaves them: a finished stage and a new worker for kept work both count from 0.
  const goingOn: Array<[string, string, TaskOverrides]> = [
    ["after a limit cut its worker off", "start_worker", { attempts: 1, cutOffThreadId: "th-1" }],
    [
      "between two stages",
      "start_pipeline_stage",
      { attempts: 0, planned: PIPELINE, pipeline: pipelineWith([STAGE_DONE]) },
    ],
    [
      "on the branch that another worker left",
      "start_worker",
      { attempts: 0, priorAttempt: { reason: "", issues: [], branch: "team/a", baseRef: "r" } },
    ],
  ];

  it.each(goingOn)("goes on up to 90%% %s", (_, type, task) => {
    expect(act(at(89), { task })).toMatchObject([{ type }]);
    expect(act(at(90), { task })).toMatchObject(PARKS);
  });

  it("does not count work that is started from nothing again", () => {
    const again: TaskOverrides[] = [
      { attempts: 0, priorAttempt: { reason: "", issues: [] } },
      { attempts: 0, planned: PIPELINE, pipeline: pipelineWith([]) },
    ];
    for (const task of again) expect(act(at(80), { task })).toMatchObject(PARKS);
  });

  it("is fixed and reviewed up to 90%", () => {
    // The last stage of a pipeline leaves no attempt behind either.
    const rejected = {
      assignee: OPUS,
      attempts: 0,
      reviewRound: 1,
      verdicts: [reviewVerdict("a", 1, { decision: "fail", score: 10 })],
    } satisfies TaskOverrides;
    const fix = { status: "reviewed" as const, task: rejected };
    expect(act(at(89), fix)).toMatchObject([{ type: "send_back" }]);
    expect(act(at(90), fix)).toMatchObject(PARKS);

    const built = { assignee: SOL, attempts: 0 };
    const options = {
      routing: routingTable({ reviewers: [OPUS] }),
      usageReserve: "auto" as const,
      reviewersPerTask: 1,
    };
    const review = { status: "awaiting_review" as const, task: built, options };
    expect(act(at(89), review)).toMatchObject([{ type: "start_reviews" }]);
    expect(act(at(90), review)).toMatchObject(PARKS);
  });
});

describe("a run with a number that its owner has set", () => {
  const act85 = (used: number, hours: number, task: TaskOverrides = {}) => {
    const quota = usageUntil(CLAUDE, { used, hours, ...WEEK });
    const routing = { quota: { [CLAUDE]: quota }, usageReserve: undefined, cutoffPercent: 85 };
    return act(quota, { task, routing });
  };

  it("uses exactly that number, however much of the window is left", () => {
    for (const hours of [0.1, 24, 144, 168]) {
      expect(act85(84, hours)).toMatchObject(STARTS);
      expect(act85(85, hours)).toMatchObject(PARKS);
      expect(act85(85, hours, { attempts: 1 })).toMatchObject(PARKS);
    }
  });

  it("keeps the order of its accounts", () => {
    const second = "claude-second";
    const profiles = schedulerInput([]).routing.profiles;
    const twin = { ...profiles[0]!, profile: { ...profiles[0]!.profile, id: second } };
    const quota = {
      [CLAUDE]: usageUntil(CLAUDE, { used: 40, hours: 100, ...WEEK }),
      [second]: usageUntil(second, { used: 40, hours: 24, ...WEEK }),
    };
    const by = [OPUS, { ...OPUS, profileId: second }];
    const routing = { quota, profiles: [...profiles, twin] };
    expect(act(quota[CLAUDE]!, { by, routing })).toMatchObject([{ assignee: by[1] }]);
    const fixed = { ...routing, usageReserve: undefined };
    expect(act(quota[CLAUDE]!, { by, routing: fixed })).toMatchObject([{ assignee: by[0] }]);
    const isOwn = { assignee: OPUS, attempts: 1 };
    expect(act(quota[CLAUDE]!, { by, routing, task: isOwn })).toMatchObject([{ assignee: OPUS }]);
  });
});
