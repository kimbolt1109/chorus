import { describe, expect, it } from "vitest";

import type { ModelRef } from "../provider/models.js";
import type { ProviderProfile } from "../provider/profiles.js";
import { isParked } from "./parking.js";
import { profileHeadroom } from "./routing.js";
import { nextTeamActions } from "./scheduler.js";
import { areasOverlap } from "./scheduling/areas.js";
import type { SchedulerInput, TeamAction } from "./scheduling/teamActions.js";
import { createRandom, type Random } from "./seededRandom.fixtures.js";
import {
  AGY,
  CAPABILITIES,
  CLAUDE,
  CODEX,
  modelRef,
  profile,
  reviewVerdict,
  routingTable,
  schedulerInput,
  teamTask,
  NOW,
  usageUntil,
} from "./team.fixtures.js";
import type { TeamTask, TeamTaskStatus } from "./teamModel.js";
import { TeamTaskStatusSchema } from "./teamModel.js";
import type { ReviewIssue } from "./teamPlan.js";

const KINDS: Record<string, ProviderProfile["kind"]> = {
  [CLAUDE]: "claude",
  [CODEX]: "codex",
  [AGY]: "acp",
  "claude-b": "claude",
};
const AREAS = ["src/a", "src/a/deep.ts", "src/b", "docs", "./tests/", "src\\b\\x.ts"];
const ROLES = ["workers", "reviewers", "judges"] as const;
const PARKABLE: TeamTaskStatus[] = ["ready", "awaiting_judge", "awaiting_review", "reviewed"];
const SEVERITIES: ReviewIssue["severity"][] = ["blocker", "major", "minor", "nit"];

function randomProfiles(random: Random) {
  return random.subset(Object.keys(KINDS), 2).map((id) =>
    profile(id, KINDS[id] ?? "claude", {
      enabled: random.chance(0.85),
      maxConcurrentSessions: random.int(1, 3),
    }),
  );
}

function randomTask(random: Random, index: number, refs: ModelRef[]): TeamTask {
  const id = `t${index}`;
  const status = random.pick(TeamTaskStatusSchema.options);
  const reviewRound = random.int(0, 3);
  const topology = random.pick(["solo", "best_of_n", "debate"] as const);
  const verdicts =
    status === "reviewed"
      ? Array.from({ length: random.int(1, 3) }, () =>
          reviewVerdict(id, reviewRound, {
            decision: random.pick(["pass", "fail"] as const),
            score: random.int(0, 100),
            issues: Array.from({ length: random.int(0, 2) }, () => ({
              severity: random.pick(SEVERITIES),
              description: `issue ${random.int(0, 3)}`,
            })),
          }),
        )
      : [];
  return teamTask(id, status, {
    assignee: random.chance(0.9) ? random.pick(refs) : null,
    ...(PARKABLE.includes(status) ? randomParking(random) : {}),
    reviewRound,
    verdicts,
    planned: {
      dependsOn: Array.from({ length: index }, (_, earlier) => `t${earlier}`).filter(() =>
        random.chance(0.3),
      ),
      area: random.subset(AREAS, 0).slice(0, 2),
      difficulty: random.pick(["easy", "medium", "hard", "hardest"] as const),
      topology,
      ...(topology === "best_of_n" ? { n: random.int(2, 4) } : {}),
    },
  });
}

/** One or two windows that start again soon, later, a moment ago, or nobody knows when. */
function randomUsage(random: Random, profileId: string) {
  const window = () => ({
    used: random.chance(0.3) ? 100 : random.int(0, 99),
    hours: random.chance(0.3) ? null : random.int(-2, 40),
  });
  return usageUntil(profileId, ...Array.from({ length: random.int(1, 2) }, window));
}

/** Some tasks have waited for quota before, and some still do. */
function randomParking(random: Random): Pick<TeamTask, "parked" | "parkCount"> {
  if (random.chance(0.6)) return {};
  const at = new Date(NOW + random.int(-5, 20) * 3_600_000).toISOString();
  return {
    parked: { until: at, opensAt: at, profileId: CLAUDE, canStartAnyway: false },
    parkCount: random.int(1, 4),
  };
}

function randomInput(seed: number): SchedulerInput {
  const random = createRandom(seed);
  const profiles = randomProfiles(random);
  const refs = profiles.flatMap((entry) => [modelRef(entry.id, "m1"), modelRef(entry.id, "m2")]);
  const prefs = () => random.subset(refs, 1);
  const active: SchedulerInput["active"] = {
    workers: {},
    reviewers: {},
    judges: {},
    merging: random.chance(0.2),
  };
  for (const entry of profiles) {
    for (let session = 0; session < random.int(0, entry.maxConcurrentSessions); session += 1) {
      const role = random.pick(ROLES);
      active[role][entry.id] = (active[role][entry.id] ?? 0) + 1;
    }
  }
  const tasks = Array.from({ length: random.int(1, 7) }, (_, index) =>
    randomTask(random, index, refs),
  );
  return schedulerInput(tasks, {
    ...(random.chance(0.5) ? { slotLimit: random.int(1, 6) } : {}),
    options: {
      maxParallel: random.int(1, 6),
      reviewersPerTask: random.int(0, 3),
      maxReviewRounds: random.int(1, 4),
      passScore: random.int(50, 100),
      usageCutoffPercent: random.int(50, 100),
      routing: routingTable({
        easy: prefs(),
        medium: prefs(),
        hard: prefs(),
        hardest: prefs(),
        reviewers: prefs(),
        judges: prefs(),
      }),
    },
    active,
    routing: {
      profiles: profiles.map((entry) => ({ profile: entry, capabilities: CAPABILITIES })),
      quota: Object.fromEntries(
        profiles.map((entry) => [
          entry.id,
          random.chance(0.4) ? null : randomUsage(random, entry.id),
        ]),
      ),
    },
  });
}

function startedSessions(actions: TeamAction[]): ModelRef[] {
  return actions.flatMap((action) => {
    switch (action.type) {
      case "start_worker":
        return action.oneAtATime === true && (action.variant?.index ?? 0) > 0
          ? []
          : [action.assignee];
      case "start_judge":
        return [action.judge];
      case "start_reviews":
        return action.reviewers.map((reviewer) => reviewer.ref);
      default:
        return [];
    }
  });
}

const HOLDING: TeamTaskStatus[] = [
  "running",
  "awaiting_judge",
  "judging",
  "awaiting_review",
  "in_review",
  "reviewed",
  "passed",
  "merging",
];

function assertInvariants(input: SchedulerInput, actions: TeamAction[]): void {
  const taskIds = new Set(input.tasks.map((task) => task.id));
  const open = [input.active.workers, input.active.reviewers, input.active.judges]
    .flatMap((counts) => Object.values(counts))
    .reduce((total, count) => total + count, 0);
  const { maxParallel } = input.run.options;
  const freeSlots = Math.max(0, Math.min(maxParallel, input.slotLimit ?? maxParallel) - open);

  for (const action of actions) {
    if ("taskId" in action)
      expect(taskIds.has(action.taskId), "action names a real task").toBe(true);
  }

  const started = startedSessions(actions);
  // A fix turn reopens its worker's session, so it spends a slot and capacity like any start.
  const resumed = actions.flatMap((action) => {
    if (action.type !== "send_back") return [];
    const assignee = input.tasks.find((task) => task.id === action.taskId)?.assignee;
    return assignee ? [assignee] : [];
  });
  expect(
    started.length + resumed.length,
    "started sessions fit the free slots",
  ).toBeLessThanOrEqual(freeSlots);

  const perProfile = new Map<string, number>();
  for (const ref of started) {
    expect(profileHeadroom(ref.profileId, input.routing), "started on an available profile").toBe(
      "available",
    );
  }
  for (const ref of [...started, ...resumed]) {
    perProfile.set(ref.profileId, (perProfile.get(ref.profileId) ?? 0) + 1);
  }
  for (const [profileId, count] of perProfile) {
    const limit = input.routing.profiles.find((entry) => entry.profile.id === profileId)?.profile
      .maxConcurrentSessions;
    const already = input.routing.activeSessions[profileId] ?? 0;
    expect(already + count, `${profileId} stays within its session limit`).toBeLessThanOrEqual(
      limit ?? 0,
    );
  }

  const merges = actions.filter((action) => action.type === "merge_task");
  expect(merges.length, "at most one merge per call").toBeLessThanOrEqual(1);
  if (merges.length === 1) {
    expect(input.active.merging).toBe(false);
    expect(input.tasks.some((task) => task.status === "merging")).toBe(false);
  }
  if (input.active.merging) {
    const ends = actions.filter((a) => a.type === "start_integration" || a.type === "fail_run");
    expect(ends, "the run does not end while a merge or its check is going on").toEqual([]);
  }

  const startedTaskIds = [
    ...new Set(actions.flatMap((a) => (a.type === "start_worker" ? [a.taskId] : []))),
  ];
  const startedTasks = input.tasks.filter((task) => startedTaskIds.includes(task.id));
  const held = input.tasks.filter((task) => HOLDING.includes(task.status) && !task.parked);
  startedTasks.forEach((task, index) => {
    for (const other of [...held, ...startedTasks.slice(index + 1)]) {
      expect(
        areasOverlap(task.planned.area, other.planned.area),
        `${task.id} does not overlap ${other.id}`,
      ).toBe(false);
    }
  });

  for (const action of actions) {
    if (action.type === "park_task") {
      expect(action.until, "it is looked at again later than now").toBeGreaterThan(NOW);
      expect(action.until).toBeGreaterThan(action.opensAt);
    }
    if (action.type !== "mark_task" || action.code !== "no_quota") continue;
    const task = input.tasks.find(({ id }) => id === action.taskId)!;
    const opens = nextTeamActions({
      ...input,
      tasks: input.tasks.map((other) =>
        other === task
          ? { ...task, parked: undefined, parkCount: 0 }
          : { ...other, status: "merged" as const },
      ),
    }).some(({ type }) => type === "park_task");
    expect(opens && (task.parkCount ?? 0) < 3, `${task.id} is given up before a reset`).toBe(false);
  }

  for (const taskId of startedTaskIds) {
    const starts = actions.flatMap((a) =>
      a.type === "start_worker" && a.taskId === taskId ? [a] : [],
    );
    const planned = input.tasks.find((task) => task.id === taskId)?.planned;
    if (planned?.topology === "solo") {
      expect(starts.length, `${taskId} starts one worker`).toBe(1);
      expect(starts[0]?.variant).toBeNull();
    } else {
      expect(starts.length, `${taskId} starts at least two workers`).toBeGreaterThanOrEqual(2);
      expect(starts.length, `${taskId} starts no more than planned`).toBeLessThanOrEqual(
        planned?.topology === "debate" ? 2 : (planned?.n ?? 2),
      );
      expect(
        starts.map((start) => start.variant?.of),
        `${taskId} reports the workers it started`,
      ).toEqual(starts.map(() => starts.length));
    }
  }

  for (const task of input.tasks) {
    const own = actions.filter((action) => "taskId" in action && action.taskId === task.id);
    const allWorkerStarts = own.every((action) => action.type === "start_worker");
    expect(allWorkerStarts || own.length === 1, `${task.id} gets one decision`).toBe(true);
  }
}

const NON_HOLDING_STATUSES = TeamTaskStatusSchema.options.filter(
  (status) => !HOLDING.includes(status),
);

/** A run with nothing open and nothing holding an area, so only the scheduler can move it on. */
function idleInputWithReadyTask(seed: number): SchedulerInput {
  const base = randomInput(seed);
  const random = createRandom(seed + 10_000);
  const tasks = base.tasks.map((task, index) => ({
    ...task,
    status:
      index === 0
        ? ("ready" as const)
        : HOLDING.includes(task.status)
          ? random.pick(NON_HOLDING_STATUSES)
          : task.status,
    verdicts: [],
  }));
  return {
    ...base,
    tasks,
    active: { workers: {}, reviewers: {}, judges: {}, merging: false },
    routing: { ...base.routing, activeSessions: {} },
  };
}

describe("nextTeamActions properties", () => {
  it("keeps every invariant across 200 seeded random inputs", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 200; seed += 1) {
      const input = randomInput(seed);
      const before = structuredClone(input);
      const actions = nextTeamActions(input);
      try {
        assertInvariants(input, actions);
        expect(nextTeamActions(input), "same input gives the same actions").toEqual(actions);
        expect(input, "input is not mutated").toEqual(before);
      } catch (error) {
        throw new Error(`seed ${seed} failed: ${error instanceof Error ? error.message : error}`);
      }
      for (const action of actions) seen.add(action.type);
    }
    for (const type of [
      "start_worker",
      "start_reviews",
      "start_judge",
      "merge_task",
      "mark_task",
      "park_task",
      "hand_over",
    ]) {
      expect(seen.has(type), `the generator produced a ${type} action`).toBe(true);
    }
  });

  it("produces an action for every idle run that has a ready task, or has one that wakes it", () => {
    let asleep = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const input = idleInputWithReadyTask(seed);
      const actions = nextTeamActions(input);
      const wakes = input.tasks.some((task) => isParked(task, NOW));
      if (actions.length === 0 && wakes) asleep += 1;
      expect(
        actions.length > 0 || wakes,
        `seed ${seed} leaves the idle run without an action or a time to wake`,
      ).toBe(true);
    }
    expect(asleep, "some of the runs only wait").toBeGreaterThan(0);
  });
});
