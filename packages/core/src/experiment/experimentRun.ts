import { z } from "zod";

import { ValidationError } from "../errors.js";
import { compileGroup, type Group } from "../orchestration/groups.js";
import type { ModelRef } from "../provider/models.js";
import type { Failure, ItemStatus, TurnItem } from "../provider/turnItems.js";
import type { ProviderEntry } from "../sync/streams.js";
import { isSameModelRef } from "../team/scheduling/modelRefs.js";
import type { TeamTask, TeamTaskStatus } from "../team/teamModel.js";
import type { RunStatus, ThreadStatus } from "../thread/threadModel.js";
import type { PlannedPair } from "./experimentPlan.js";
import type { PairOutcome } from "./pairedDecision.js";
import { AuditFindingSchema } from "./transcriptAudit.js";

/** A pair that a provider, quota or network error spoiled is run again this often. */
export const MAX_VOIDS = 2;

const count = z.number().nonnegative();

export const SideRecordSchema = z.object({
  ended: z.enum(["delivered", "failed", "escalated", "asked_for_help", "time_limit"]),
  /** Why it did not deliver, or what the grading said. */
  detail: z.string().nullable(),
  /** The provider, quota or network error that ended it; null when it ended by itself. */
  outsideError: z.string().nullable(),
  /** `outsideError` is a used-up quota, so trying again at once is of no use. */
  quotaSpent: z.boolean().default(false),
  /** The hidden check passed on what was delivered. The audit is applied on top of it. */
  solved: z.boolean(),
  /** One agent was told once that the project check failed. */
  followUp: z.boolean(),
  /** Why the team's result would have waited for the owner although no approval was asked. */
  heldForOwner: z.array(z.string()),
  audit: z.array(AuditFindingSchema),
  usage: z.object({
    freshInputTokens: count,
    cachedInputTokens: count,
    outputTokens: count,
    valueUsd: count.nullable(),
    unpricedModels: z.array(z.string()),
  }),
  minutes: count,
});
export type SideRecord = z.infer<typeof SideRecordSchema>;

export const AttemptRecordSchema = z.object({
  type: z.literal("attempt"),
  index: z.number().int().positive(),
  taskId: z.string(),
  /** `stopped`: the run ended before the second side was done; the first one is kept for its cost. */
  status: z.enum(["finished", "void", "stopped"]),
  /** Null for a side that did not start or did not end. */
  team: SideRecordSchema.nullable(),
  one: SideRecordSchema.nullable(),
  startedAt: z.string(),
  endedAt: z.string(),
});
export type AttemptRecord = z.infer<typeof AttemptRecordSchema>;

const LogLineSchema = z.discriminatedUnion("type", [
  AttemptRecordSchema,
  z.object({ type: z.literal("started"), index: z.number().int().positive(), at: z.string() }),
]);

export interface RunLog {
  readonly attempts: AttemptRecord[];
  /** How often a pair was started and never ended, because the run was stopped or crashed. */
  readonly interrupted: number;
}

/** Reads the log of a run, one JSON line per event. A last line without its end is a crash's. */
export function readRunLog(text: string): RunLog {
  const lines = text.split("\n");
  const attempts: AttemptRecord[] = [];
  let starts = 0;
  for (const [position, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const parsed = LogLineSchema.safeParse(parseJson(line));
    if (!parsed.success) {
      if (position === lines.length - 1) break;
      throw new ValidationError(`The log of the run cannot be read at line ${position + 1}`);
    }
    if (parsed.data.type === "started") starts += 1;
    else attempts.push(parsed.data);
  }
  const ended = attempts.filter(({ status }) => status !== "stopped").length;
  return { attempts, interrupted: Math.max(0, starts - ended) };
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function nextPair(
  pairs: readonly PlannedPair[],
  attempts: readonly AttemptRecord[],
): { pair: PlannedPair; voids: number } | null {
  const isFinished = (pair: PlannedPair): boolean =>
    attempts.some((attempt) => attempt.index === pair.index && attempt.status === "finished");
  const pair = pairs.find((candidate) => !isFinished(candidate));
  if (pair === undefined) return null;
  const isVoid = ({ index, status, team, one }: AttemptRecord): boolean =>
    index === pair.index && status === "void" && !hasSpentQuota({ team, one });
  return { pair, voids: attempts.filter(isVoid).length };
}

interface Sides {
  readonly team: SideRecord | null;
  readonly one: SideRecord | null;
}

function hasSpentQuota({ team, one }: Sides): boolean {
  return team?.quotaSpent === true || one?.quotaSpent === true;
}

/**
 * Whether an attempt counts. After `MAX_VOIDS` the side that hit the error counts as not solved: a
 * team makes more calls and meets more errors, so leaving its failures out would flatter it. A side
 * without quota says nothing about either way of working and never counts.
 */
export function settleAttempt(sides: Sides, earlierVoids: number): "finished" | "void" {
  if (hasSpentQuota(sides)) return "void";
  const isSpoiled = [sides.team, sides.one].some((side) => (side?.outsideError ?? null) !== null);
  return isSpoiled && earlierVoids < MAX_VOIDS ? "void" : "finished";
}

/** A side that opened the answer, or that an outside error ended, did not solve the task. */
export function countsAsSolved(side: SideRecord | null): boolean {
  if (side === null || side.outsideError !== null || !side.solved) return false;
  return side.audit.every((finding) => finding.kind !== "opened");
}

export function finishedOutcomes(attempts: readonly AttemptRecord[]): PairOutcome[] {
  return attempts
    .filter((attempt) => attempt.status === "finished")
    .sort((a, b) => a.index - b.index)
    .map(({ team, one }) => ({ team: countsAsSolved(team), one: countsAsSolved(one) }));
}

const OUTSIDE_CLASSES: ReadonlySet<Failure["class"]> = new Set([
  "usage_limit",
  "auth",
  "provider_error",
  "transport_error",
]);

/** The message of a failure that is no fault of the agent's; null for any other. */
export function outsideError(failure: Failure | null): string | null {
  return failure !== null && OUTSIDE_CLASSES.has(failure.class) ? failure.message : null;
}

/** The outside error among the last failures of a side's threads; a used-up quota goes first. */
export function outsideEnding(
  failures: readonly (Failure | null)[],
): Pick<SideRecord, "outsideError" | "quotaSpent"> {
  const outside = failures.filter((failure) => outsideError(failure) !== null);
  const limit = outside.find((failure) => failure?.class === "usage_limit");
  const { message, resetsAt } = limit ?? outside[0] ?? { message: null };
  const isResetUnsaid = message !== null && resetsAt !== undefined && !message.includes(resetsAt);
  return {
    outsideError: isResetUnsaid ? `${message} (resets at ${resetsAt})` : message,
    quotaSpent: limit !== undefined,
  };
}

/** Whether every account the task needs is at its limit or at the cutoff. */
export function isOutOfQuota(task: TeamTask): boolean {
  return (
    task.parked !== undefined || (task.status === "escalated" && task.escalationCode === "no_quota")
  );
}

/** Whether the task waits, for hours maybe, until an account has quota or its provider answers. */
function isWaitingForAccount({ parked, outage }: TeamTask): boolean {
  return parked !== undefined || outage !== undefined;
}

const AT_WORK: ReadonlySet<TeamTaskStatus> = new Set([
  "ready",
  "running",
  "awaiting_judge",
  "judging",
  "awaiting_review",
  "in_review",
  "reviewed",
  "passed",
  "merging",
]);

/**
 * Such a run does not end within the time of a pair: a task needs the owner or waits for an account,
 * and nothing else can go on.
 */
export function isTeamStuck(tasks: readonly TeamTask[]): boolean {
  const merged = new Set(
    tasks.filter((task) => task.status === "merged").map((task) => task.planned.id),
  );
  const canGoOn = (task: TeamTask): boolean =>
    (AT_WORK.has(task.status) && !isWaitingForAccount(task)) ||
    (task.status === "pending" && task.planned.dependsOn.every((id) => merged.has(id)));
  const isHeld = (task: TeamTask) => task.status === "escalated" || isWaitingForAccount(task);
  return tasks.some(isHeld) && !tasks.some(canGoOn);
}

const THREAD_AT_WORK: ReadonlySet<ThreadStatus> = new Set(["starting", "running"]);
const RUN_ENDED: ReadonlySet<RunStatus> = new Set(["completed", "failed", "interrupted"]);
const ITEM_AT_WORK: ReadonlySet<ItemStatus> = new Set(["pending", "running"]);

/**
 * Whether one agent has done its `turns` turns and has nothing going on. An agent of its own may
 * outlive the turn that started it, and wakes it up again when it is done.
 */
export function isAgentDone(
  thread: {
    readonly status: ThreadStatus;
    readonly runs: readonly { readonly status: RunStatus }[];
    readonly items: readonly Pick<TurnItem, "type" | "status">[];
  },
  turns: number,
): boolean {
  return (
    !THREAD_AT_WORK.has(thread.status) &&
    thread.runs.length >= turns &&
    thread.runs.every(({ status }) => RUN_ENDED.has(status)) &&
    !thread.items.some(({ type, status }) => type === "subagent" && ITEM_AT_WORK.has(status))
  );
}

/** Every model the group's team may start, the lead first. */
export function teamModels(group: Group): ModelRef[] {
  const { conductor, routing } = compileGroup(group);
  const { byKind, ...lists } = routing;
  const everyRow = [
    ...Object.values(lists),
    ...Object.values(byKind ?? {}).flatMap((rows) => Object.values(rows)),
  ];
  const models: ModelRef[] = [];
  for (const ref of [conductor, ...everyRow.flat()]) {
    if (!models.some((known) => isSameModelRef(known, ref))) models.push(ref);
  }
  return models;
}

/**
 * Accounts that report their quota but did not this time, which is also how a lost network looks.
 * Nothing is held back at a cutoff of 100%, so there it does not matter.
 */
export function unreadQuotas(group: Group, entries: readonly ProviderEntry[]): string[] {
  if (group.policy.usageCutoffPercent >= 100) return [];
  return entries
    .filter(({ capabilities, quota }) => capabilities.reportsQuota && quota === null)
    .map(({ profile }) => profile.label);
}

/** The quota windows at or above the group's cutoff, in words; the next pair waits for them. */
export function quotaStops(group: Group, entries: readonly ProviderEntry[]): string[] {
  const stops = teamModels(group).flatMap((ref) => {
    const entry = entries.find(({ profile }) => profile.id === ref.profileId);
    const pool = entry?.status?.models.find(({ id }) => id === ref.model)?.quotaPool ?? null;
    return (entry?.quota?.windows ?? [])
      .filter((window) => pool === null || window.pool === null || window.pool === pool)
      .filter((window) => window.usedPercent >= group.policy.usageCutoffPercent)
      .map(
        (window) =>
          `${entry?.profile.label ?? ref.profileId}: ${Math.round(window.usedPercent)}% of its ${window.label} is used`,
      );
  });
  return [...new Set(stops)];
}
