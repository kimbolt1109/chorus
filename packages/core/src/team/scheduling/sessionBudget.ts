import type { ModelRef } from "../../provider/models.js";
import { type RoutingContext, withSessionReserved } from "../routing.js";
import type { TeamTask, TeamTaskStatus } from "../teamModel.js";
import { areasOverlap } from "./areas.js";
import type { SchedulerInput } from "./teamActions.js";

/** Statuses whose task holds its area of the working tree: until its work is on the run's branch. */
const AREA_HOLDING_STATUSES: readonly TeamTaskStatus[] = [
  "running",
  "awaiting_judge",
  "judging",
  "awaiting_review",
  "in_review",
  "reviewed",
  "passed",
  "merging",
];

/**
 * What one scheduler call may still spend. It is created per call and updated as actions are
 * planned, so a single call can never hand out more sessions than there are slots or capacity.
 */
export interface SessionBudget {
  /** Sessions that may be open at once for now. */
  slotLimit: number;
  freeSlots: number;
  routing: RoutingContext;
  /** Areas held by tasks in flight, including tasks started earlier in this call. */
  heldAreas: string[][];
  /** Areas of the pipelines between two stages, of which the first may go on. */
  areasBetweenStages: string[][];
  /** Sessions open at the start of the call plus those started since. */
  sessionsInFlight: number;
  /** Set when a review round is waiting for slots; new work must not take them meanwhile. */
  reviewWaitingForSlots: boolean;
  /** Set while one round is being checked; the next one opens after it. */
  isCheckingReview: boolean;
}

/** Whether a pipeline task has finished a stage: its folder already holds work on its files. */
export function isUnderWay(task: TeamTask): boolean {
  return (task.pipeline?.completedStages.length ?? 0) > 0;
}

/** Whether a task that waited for quota, and gave its files up for that time, can have them back. */
export function areFilesFree({ planned }: TeamTask, budget: SessionBudget): boolean {
  const held = [...budget.heldAreas, ...budget.areasBetweenStages];
  return !held.some((area) => areasOverlap(planned.area, area));
}

function sumSessions(counts: Record<string, number>): number {
  return Object.values(counts).reduce((total, count) => total + count, 0);
}

export function createSessionBudget(input: SchedulerInput, tasks: TeamTask[]): SessionBudget {
  const open =
    sumSessions(input.active.workers) +
    sumSessions(input.active.reviewers) +
    sumSessions(input.active.judges);
  // A task that waits for quota gives its files up, as one that was handed to its owner does.
  const holding = tasks.filter(({ parked }) => parked === undefined);
  const areasOf = (some: TeamTask[]) => some.map(({ planned }) => planned.area);
  const { maxParallel } = input.run.options;
  const slotLimit = Math.min(maxParallel, input.slotLimit ?? maxParallel);
  return {
    slotLimit,
    freeSlots: Math.max(0, slotLimit - open),
    routing: input.routing,
    heldAreas: areasOf(holding.filter(({ status }) => AREA_HOLDING_STATUSES.includes(status))),
    areasBetweenStages: areasOf(
      holding.filter((task) => task.status === "ready" && isUnderWay(task)),
    ),
    sessionsInFlight: open,
    reviewWaitingForSlots: false,
    isCheckingReview: input.active.checkingReview === true,
  };
}

/** Records sessions about to start: one slot and one unit of profile capacity each. */
export function reserveSessions(budget: SessionBudget, refs: ModelRef[]): void {
  for (const ref of refs) {
    budget.routing = withSessionReserved(budget.routing, ref.profileId);
  }
  budget.freeSlots -= refs.length;
  budget.sessionsInFlight += refs.length;
}

export function isIdle(budget: SessionBudget): boolean {
  return budget.sessionsInFlight === 0;
}
