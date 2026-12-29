import type { Group } from "../orchestration/groups.js";
import type { ExperimentPlanInput, ExperimentTask } from "./experimentPlan.js";
import type { AttemptRecord, SideRecord } from "./experimentRun.js";

/** One Claude lead that also builds, and a Codex reviewer. */
export const GROUP: Group = {
  id: "daily",
  name: "Daily team",
  members: [
    {
      id: "lead",
      ref: { profileId: "claude", model: "opus", effort: "high" },
      seats: ["lead", "builder"],
      strength: "heavy",
      lens: null,
    },
    {
      id: "reviewer",
      ref: { profileId: "codex", model: "gpt-6.2-sol" },
      seats: ["reviewer", "judge"],
      strength: "heavy",
      lens: null,
    },
  ],
  policy: {
    maxParallel: 3,
    reviewersPerTask: 1,
    maxReviewRounds: 3,
    passScore: 80,
    usageCutoffPercent: 85,
    requirePlanApproval: true,
    requireFinalApproval: true,
    reviewIsolation: "allow_isolated",
    budget: { maxAgentTurns: null, maxMinutes: null },
  },
  advancedRouting: null,
};

export function experimentTasks(count: number): ExperimentTask[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `task-${index + 1}`,
    repo: "C:/work/shop",
    base: `base${index}`,
    reference: `fix${index}`,
    goal: `Fix problem ${index + 1}`,
    setup: null,
    projectCheck: "npm test",
    hiddenCheck: "node --test hidden",
    hiddenFiles: ["hidden/fix.test.mjs"],
  }));
}

export function planInput(tasks: number, overrides: object = {}): ExperimentPlanInput {
  return {
    version: 1,
    name: "daily-team",
    seed: "2026-12-27",
    group: GROUP,
    tasks: experimentTasks(tasks),
    ...overrides,
  };
}

/** A side that delivered and solved its task. */
export function sideRecord(overrides: Partial<SideRecord> = {}): SideRecord {
  return {
    ended: "delivered",
    detail: null,
    outsideError: null,
    quotaSpent: false,
    solved: true,
    followUp: false,
    heldForOwner: [],
    audit: [],
    usage: {
      freshInputTokens: 1,
      cachedInputTokens: 0,
      outputTokens: 0,
      valueUsd: 0,
      unpricedModels: [],
    },
    minutes: 1,
    ...overrides,
  };
}

/** A finished pair that only the team solved. */
export function attemptRecord(
  index: number,
  overrides: Partial<AttemptRecord> = {},
): AttemptRecord {
  return {
    type: "attempt",
    index,
    taskId: `task-${index}`,
    status: "finished",
    team: sideRecord(),
    one: sideRecord({ solved: false }),
    startedAt: "2026-12-27T10:00:00.000Z",
    endedAt: "2026-12-27T11:00:00.000Z",
    ...overrides,
  };
}
