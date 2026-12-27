import { z } from "zod";

import { GroupSchema } from "../orchestration/groups.js";
import { ModelPriceSchema } from "../preferences.js";
import { ProviderProfileSchema } from "../provider/profiles.js";
import { orderBySeed } from "../seededOrder.js";
import { verdictOdds, type StopRule } from "./pairedDecision.js";

/** Below this, a result says little about other tasks. */
const ENOUGH_TASKS = 20;
const DEFAULT_PAIRS = 80;
/** Up to this many pairs the fixed rule finds more than the open-ended one. */
const FIXED_RULE_PAIRS = 60;
/** The share of pairs in which the two sides differ, for telling what a plan can show. */
const USUAL_DIFFERING = 0.25;
/** What a team run costs in runs of one agent until the experiment has measured it. */
const ASSUMED_COST_FACTOR = 4;

const revision = z
  .string()
  .regex(/^[^-\s][^\s]*$/, "must be a commit id, a tag or a branch without blanks");
const command = z.string().trim().min(1);
/** Relative, with forward slashes, and never into the project's own `.git`. */
const pathInProject = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !/^([/~]|[a-z]:)|\\/i.test(path) &&
      path.split("/").every((part) => !["", ".", "..", ".git"].includes(part.toLowerCase())),
    { message: "must be a path inside the project, written with /" },
  );

export const ExperimentTaskSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "use lowercase letters, digits and dashes"),
  /** Absolute path of the Git repository. */
  repo: z.string().min(1),
  /** The commit both sides start from. */
  base: revision,
  /** A commit that solves the task; it only proves that the hidden check works. */
  reference: revision,
  /** What both sides are asked to do. */
  goal: z.string().trim().min(1),
  /** Run in the copy before anything else, such as "npm ci". */
  setup: command.nullable().default(null),
  /** The check both sides may see. */
  projectCheck: command.nullable().default(null),
  /** Decides whether the task is solved; neither side sees it. */
  hiddenCheck: command,
  /**
   * Files of the hidden check that are taken from the reference commit. A file of the same name in
   * the experiment's `hidden/<task id>` folder wins.
   */
  hiddenFiles: z.array(pathInProject).default([]),
});
export type ExperimentTask = z.infer<typeof ExperimentTaskSchema>;

/** One question per experiment: a group against its own lead model working alone. */
export const ExperimentPlanSchema = z
  .strictObject({
    version: z.literal(1),
    name: z.string().trim().min(1),
    /** Decides the order of the tasks and which side goes first. */
    seed: z.string().min(1),
    group: GroupSchema,
    /** Accounts that differ from Uriel's own defaults. Never put a key or a token here. */
    profiles: z.array(ProviderProfileSchema).default([]),
    /** Prices for models Uriel has no price for. */
    prices: z.record(z.string(), ModelPriceSchema).default({}),
    /** How often every task is done. More than 4 repeats tell more about the tasks than the team. */
    passes: z.number().int().min(1).max(4).default(4),
    pairs: z.number().int().min(1).default(DEFAULT_PAIRS),
    giveUp: z.enum(["not_ahead", "level"]).default("not_ahead"),
    minutesPerSide: z.number().min(0.1).max(600).default(60),
    minutesPerCheck: z.number().min(0.1).max(120).default(10),
    tasks: z.array(ExperimentTaskSchema).min(1),
  })
  .refine((plan) => new Set(plan.tasks.map((task) => task.id)).size === plan.tasks.length, {
    message: "every task needs an id of its own",
    path: ["tasks"],
  })
  .refine((plan) => plan.giveUp !== "level" || plannedPairCount(plan) > FIXED_RULE_PAIRS, {
    message: `"level" needs a plan of more than ${FIXED_RULE_PAIRS} pairs. The rule for smaller plans always gives up half way when the team is not ahead`,
    path: ["giveUp"],
  });
export type ExperimentPlan = z.infer<typeof ExperimentPlanSchema>;
export type ExperimentPlanInput = z.input<typeof ExperimentPlanSchema>;

export type ExperimentSide = "team" | "one";

export interface PlannedPair {
  /** 1-based position in the experiment. */
  readonly index: number;
  readonly pass: number;
  readonly taskId: string;
  readonly first: ExperimentSide;
}

interface PlanSize {
  readonly pairs: number;
  readonly passes: number;
  readonly tasks: readonly unknown[];
}

export function plannedPairCount(plan: PlanSize): number {
  return Math.min(plan.pairs, plan.tasks.length * plan.passes);
}

export function stopRuleFor(plan: ExperimentPlan): StopRule {
  const maxPairs = plannedPairCount(plan);
  const kind = maxPairs <= FIXED_RULE_PAIRS ? "fixed" : "open_ended";
  return { kind, maxPairs, giveUp: plan.giveUp };
}

/**
 * All pairs in the order they run. Each pass shuffles the tasks anew, and in each pass the team goes
 * first for half of them, so a slow hour or a new model version hits both sides alike.
 */
export function orderPairs(plan: ExperimentPlan): PlannedPair[] {
  const ids = plan.tasks.map((task) => task.id);
  const pairs: PlannedPair[] = [];
  for (let pass = 1; pass <= plan.passes; pass += 1) {
    const seed = `${plan.seed}:${pass}`;
    const teamFirst = new Set(
      orderBySeed(ids, `${seed}:first`, (id) => id).slice(0, Math.floor(ids.length / 2)),
    );
    for (const taskId of orderBySeed(ids, seed, (id) => id)) {
      const first = teamFirst.has(taskId) ? "team" : "one";
      pairs.push({ index: pairs.length + 1, pass, taskId, first });
    }
  }
  return pairs.slice(0, plannedPairCount(plan));
}

/** The plan as one text that is the same for the same settings, however the file is laid out. */
export function planFingerprint(plan: ExperimentPlan): string {
  return JSON.stringify(plan);
}

export interface PlanProgress {
  readonly finishedPairs: number;
  /** Team cost divided by one-agent cost in the finished pairs; null before that is known. */
  readonly costFactor: number | null;
}

/** What the owner has to know before a run starts: its size, its cost and what it can show. */
export function describePlan(
  plan: ExperimentPlan,
  progress: PlanProgress = { finishedPairs: 0, costFactor: null },
): string[] {
  const rule = stopRuleFor(plan);
  const left = Math.max(0, rule.maxPairs - progress.finishedPairs);
  const factor = progress.costFactor ?? ASSUMED_COST_FACTOR;
  const inOneAgentRuns = Math.round(left * (1 + factor));
  const more = progress.finishedPairs > 0 ? " more" : "";
  const lines = [
    `At most ${left}${more} pairs: ${left} runs of one agent and ${left} team runs, on your own quota. A team run starts several agents itself.`,
    `If a team run uses ${formatFactor(factor)} times what one agent uses${progress.costFactor === null ? " (a guess until pairs have finished)" : " (measured so far)"}, that is as much as about ${inOneAgentRuns} runs of one agent. It stops early when it can.`,
    describePower(rule),
  ];
  if (plan.tasks.length < ENOUGH_TASKS) {
    lines.push(
      `Only ${plan.tasks.length} different tasks: the result says little about other tasks, and repeating so few makes a false winner more likely.`,
    );
  }
  return lines;
}

function describePower(rule: StopRule): string {
  const found = (gain: number): number =>
    verdictOdds(rule, { gain, differing: USUAL_DIFFERING }).team_better;
  const timesInTen = (gain: number): string => {
    const times = Math.round(found(gain) * 10);
    return times === 0 ? "almost never" : `about ${times} ${times === 1 ? "time" : "times"} in 10`;
  };
  const large =
    found(0.2) >= 0.8
      ? `This can show a gain of about 20 points (found ${timesInTen(0.2)}).`
      : `This plan is small. How often it finds a gain of 20 points: ${timesInTen(0.2)}.`;
  return `${large} It will usually miss a gain of 10 points (found ${timesInTen(0.1)}) and cannot show 5 points.`;
}

function formatFactor(factor: number): string {
  return String(Math.round(factor * 10) / 10);
}
