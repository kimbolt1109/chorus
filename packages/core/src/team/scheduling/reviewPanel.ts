import type { ModelRef } from "../../provider/models.js";
import { branchWriters } from "../branchWriters.js";
import {
  isReviewCandidate,
  pickReviewers,
  profileHeadroom,
  providerIdentityOf,
  type RoutingContext,
} from "../routing.js";
import type { TeamRun, TeamTask } from "../teamModel.js";
import { allPrefsDepleted } from "./depletion.js";
import { isSameModelRef } from "./modelRefs.js";
import { hasItsFiles, quotaStop, routingFor } from "./quotaStop.js";
import { reserveSessions, type SessionBudget } from "./sessionBudget.js";
import type { ReviewSeat, TeamAction } from "./teamActions.js";

/**
 * The reviewers to choose from: those whose provider wrote none of the branch, such as a failed
 * attempt's or an earlier stage's. Only when none of them can ever serve is the whole list used;
 * the current author is left out of either.
 */
export function reviewerPrefs(
  worker: ModelRef,
  task: TeamTask,
  all: ModelRef[],
  ctx: RoutingContext,
): { prefs: ModelRef[]; wrote: (ref: ModelRef) => boolean } {
  const writers = new Set(branchWriters(task).map((id) => providerIdentityOf(id, ctx)));
  const wrote = (ref: ModelRef) => writers.has(providerIdentityOf(ref.profileId, ctx));
  const untouched = all.filter((ref) => !wrote(ref));
  const able = untouched.filter((ref) => isReviewCandidate(worker, ref, ctx));
  return { prefs: allPrefsDepleted(able, ctx) ? all : untouched, wrote };
}

/** Whether the reviewer can answer now or once its account is free again. */
function canServe(ref: ModelRef, ctx: RoutingContext): boolean {
  const headroom = profileHeadroom(ref.profileId, ctx, ref.model);
  return headroom === "available" || headroom === "busy";
}

/**
 * Up to `count` reviewers, each model once: first those that can start now, then those whose
 * account is only busy, who take their seat when it is free.
 */
export function pickPanel(
  worker: ModelRef,
  prefs: ModelRef[],
  count: number,
  ctx: RoutingContext,
): { ready: ReviewSeat[]; waiting: ReviewSeat[] } {
  const ready: ReviewSeat[] = pickReviewers(worker, prefs, count, ctx);
  const waiting: ReviewSeat[] = [];
  for (const ref of prefs) {
    if (ready.length + waiting.length >= count) break;
    if (!isReviewCandidate(worker, ref, ctx) || !canServe(ref, ctx)) continue;
    if ([...ready, ...waiting].some((seat) => isSameModelRef(seat.ref, ref))) continue;
    waiting.push({ ref, independent: true });
  }
  return { ready, waiting };
}

function isEmpty(panel: ReturnType<typeof pickPanel>): boolean {
  return panel.ready.length + panel.waiting.length === 0;
}

/**
 * Seats the reviewers an open round still waits for, as far as slots and accounts allow. One who can
 * no longer answer is replaced by somebody not on the panel, or given up. Null when nothing changes.
 */
export function seatWaitingReviewers(
  task: TeamTask,
  run: TeamRun,
  budget: SessionBudget,
): TeamAction | null {
  const seats = task.reviewPanel?.seats ?? [];
  const waiting = seats.filter((seat) => !seat.seated);
  const worker = task.assignee;
  if (waiting.length === 0 || worker === null) return null;

  const ctx = routingFor(task, budget.routing);
  const { prefs, wrote } = reviewerPrefs(worker, task, run.options.routing.reviewers, ctx);
  const staying = waiting.filter(({ ref }) => canServe(ref, ctx));
  const answered = task.verdicts.filter((v) => v.round === task.reviewRound);
  const asked = [...seats.map(({ ref }) => ref), ...answered.map((v) => v.reviewer)];
  const others = prefs.filter((ref) => !asked.some((taken) => isSameModelRef(taken, ref)));
  const lost = waiting.length - staying.length;
  const replacements = pickPanel(worker, others, lost, ctx);
  const isRoundEmpty = waiting.length === seats.length && answered.length === 0;
  const isNeeded = isRoundEmpty || waiting.some((seat) => seat.isOwed === true);
  if (isNeeded && lost === waiting.length && isEmpty(replacements)) {
    const able = others.filter((ref) => isReviewCandidate(worker, ref, ctx));
    const everybody = [...waiting.map(({ ref }) => ref), ...able];
    const stop = quotaStop(task, everybody, ctx, "no reviewer with quota");
    if (stop === "asleep") return null;
    if (stop !== "go" && stop.type === "park_task") return stop;
  }

  const seated: ReviewSeat[] = [];
  const later: ReviewSeat[] = [];
  if (!hasItsFiles(task, budget)) return null;
  for (const { ref, independent } of [...staying, ...replacements.ready, ...replacements.waiting]) {
    const canStart =
      budget.freeSlots > 0 &&
      profileHeadroom(ref.profileId, routingFor(task, budget.routing), ref.model) === "available";
    if (canStart) reserveSessions(budget, [ref]);
    (canStart ? seated : later).push({ ref, independent });
  }
  if (seated.length === 0 && lost === 0) return null;
  return {
    type: "seat_reviewers",
    taskId: task.id,
    reviewers: seated,
    waiting: later,
    ...(seated.some(({ ref }) => wrote(ref)) ? { sharedAuthorship: true as const } : {}),
  };
}
