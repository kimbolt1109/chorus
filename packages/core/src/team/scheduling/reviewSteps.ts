import type { ModelRef } from "../../provider/models.js";
import { reviewersStillNeeded } from "../retryContext.js";
import { decideReview } from "../review.js";
import {
  agentsWithMode,
  atSessionLimit,
  isReviewCandidate,
  type RoutingContext,
  withoutCutoff,
  workerPreferences,
} from "../routing.js";
import type { TeamOptions, TeamRun, TeamTask } from "../teamModel.js";
import { allPrefsDepleted } from "./depletion.js";
import { isSameModelRef } from "./modelRefs.js";
import { hasItsFiles, isWorn, quotaStop, routingFor } from "./quotaStop.js";
import { pickPanel, reviewerPrefs } from "./reviewPanel.js";
import { isIdle, reserveSessions, type SessionBudget } from "./sessionBudget.js";
import type { ReviewSeat, SchedulerInput, TeamAction } from "./teamActions.js";

/** A task whose reviewers have all answered: pass it, send it back, or hand it to the user. */
export function decideReviewedTask(task: TeamTask, options: TeamOptions): TeamAction {
  const decision = decideReview(task.verdicts, task.reviewRound, options);
  switch (decision.outcome) {
    case "passed":
      return { type: "mark_task", taskId: task.id, status: "passed" };
    case "changes_requested":
      return { type: "send_back", taskId: task.id, issues: decision.issues };
    case "escalated":
      return {
        type: "mark_task",
        taskId: task.id,
        status: "escalated",
        reason: decision.reason,
      };
  }
}

/**
 * A fix turn reopens the worker's session, so it waits for a free slot like any other start. While
 * the worker's account has no quota, another one takes over the branch, or the task waits.
 */
export function admitSendBack(
  task: TeamTask,
  action: TeamAction,
  budget: SessionBudget,
  options: TeamOptions,
): TeamAction | null {
  const worker = task.assignee;
  if (action.type !== "send_back" || !worker) return action;
  // The number of a run without the reserve is for what starts, and a fix goes on with work.
  const isReserved = budget.routing.usageReserve === "auto";
  const allowed = routingFor(task, budget.routing);
  const routing = isReserved ? allowed : withoutCutoff(allowed);
  const reason = "the worker's account has no quota";
  const stop = quotaStop(task, [worker], routing, reason);
  // With no reset time to wait for, the turn is tried once: it finds out whether the account is
  // closed.
  const isUnknown = stop !== "go" && stop !== "asleep" && stop.type === "mark_task";
  const isTried = isUnknown && !isWorn(task) && !wasCutOff(worker, routing);
  if (stop !== "go" && !isTried) {
    // Whoever takes over starts a session of its own, so the number holds for them.
    const others = fixersFor(task, options, allowed);
    if (!allPrefsDepleted(others, allowed)) {
      return hasItsFiles(task, budget) ? { type: "hand_over", taskId: task.id } : null;
    }
    const next = isUnknown ? quotaStop(task, others, allowed, reason) : stop;
    return next === "asleep" || next === "go" ? null : next;
  }
  if (!hasItsFiles(task, budget)) return null;
  if (budget.freeSlots < 1 || atSessionLimit(worker.profileId, budget.routing)) return null;
  reserveSessions(budget, [worker]);
  return action;
}

/** Whether a turn found out that the model has no quota, and nobody knows for how long. */
function wasCutOff({ profileId, model }: ModelRef, { limits = [] }: RoutingContext): boolean {
  return limits.some(
    (hit) => hit.profileId === profileId && hit.model === model && hit.until === null,
  );
}

/**
 * Who else could go on with the branch of a task between two reviews. Only a plain task's branch can
 * change hands; the others keep their worker.
 */
export function fixersFor(task: TeamTask, options: TeamOptions, ctx: RoutingContext): ModelRef[] {
  if (task.planned.topology !== "solo") return [];
  const prefs = agentsWithMode(
    workerPreferences(options.routing, task.planned, null),
    ctx.workerMode,
    ctx,
  );
  return prefs.filter((ref) => task.assignee === null || !isSameModelRef(ref, task.assignee));
}

/** Merges are serialised: the earliest passed task goes first, and only when none is merging. */
export function pickMergeAction(
  tasks: TeamTask[],
  active: SchedulerInput["active"],
): TeamAction | null {
  if (active.merging || tasks.some((task) => task.status === "merging")) return null;
  const next = tasks.find((task) => task.status === "passed");
  return next ? { type: "merge_task", taskId: next.id } : null;
}

/**
 * Opens the next review round of a task, with whoever of its reviewers can start now; the others
 * take their seats one by one. A run that could never seat the whole round at once opens it only
 * when nothing else is running. A round that waits for a slot holds it: no new task starts in the
 * same call. A run that wants no reviewers still gets the round, empty: the server's own gates run
 * in it. Those gates are slow and share the machine, so one round opens at a time.
 */
export function startReviewRound(
  task: TeamTask,
  run: TeamRun,
  budget: SessionBudget,
): TeamAction | null {
  const { reviewersPerTask, routing } = run.options;
  const round = task.reviewRound + 1;
  const open = (reviewers: ReviewSeat[]) => {
    budget.isCheckingReview = true;
    return { type: "start_reviews" as const, taskId: task.id, round, reviewers };
  };
  const escalate = (reason: string): TeamAction => ({
    type: "mark_task",
    taskId: task.id,
    status: "escalated",
    reason,
  });
  if (reviewersPerTask === 0) return budget.isCheckingReview ? null : open([]);

  const worker = task.assignee;
  if (!worker) return escalate("no worker assignment recorded, so reviewers cannot be chosen");

  const ctx = routingFor(task, budget.routing);
  const { prefs, wrote } = reviewerPrefs(worker, task, routing.reviewers, ctx);
  const answered = task.verdicts.filter((verdict) => verdict.round === round).length;
  const others = reviewersStillNeeded(
    task,
    round,
    prefs.map((ref) => ({ ref })),
    prefs.length + answered,
  ).map(({ ref }) => ref);
  const wanted = Math.max(0, reviewersPerTask - answered);
  const { ready, waiting } = pickPanel(worker, others, wanted, ctx);
  // Uriel may have stopped while the round waited for one more reviewer.
  const isOwed = wanted > 0 && task.parked !== undefined;
  if (ready.length === 0 && waiting.length === 0 && (answered === 0 || isOwed)) {
    const candidates = others.filter((ref) => isReviewCandidate(worker, ref, ctx));
    if (candidates.length === 0) return escalate("no read-only reviewer on a different provider");
    const stop = quotaStop(task, candidates, ctx, "no reviewer with quota");
    return stop === "go" || stop === "asleep" ? null : stop;
  }
  if (!hasItsFiles(task, budget)) return null;
  if (budget.isCheckingReview || (ready.length === 0 && waiting.length > 0)) return null;
  if (ready.length === 0) return open([]);

  const fitsAtOnce =
    budget.slotLimit >= reviewersPerTask || ready.length + waiting.length <= budget.freeSlots;
  if (budget.freeSlots < 1 || !(fitsAtOnce || isIdle(budget))) {
    budget.reviewWaitingForSlots = true;
    return null;
  }

  const reviewers = ready.slice(0, budget.freeSlots);
  const later = [...ready.slice(reviewers.length), ...waiting];
  reserveSessions(
    budget,
    reviewers.map((reviewer) => reviewer.ref),
  );
  return {
    ...open(reviewers),
    ...(later.length > 0 ? { waiting: later } : {}),
    ...(reviewers.some(({ ref }) => wrote(ref)) ? { sharedAuthorship: true as const } : {}),
  };
}
