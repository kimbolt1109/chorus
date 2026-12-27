import type { Group } from "../orchestration/groups.js";
import type { ExperimentPlanInput, ExperimentTask } from "./experimentPlan.js";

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
