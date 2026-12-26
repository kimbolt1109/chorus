import { branchWriters } from "../branchWriters.js";
import { decideReview } from "../review.js";
import {
  atSessionLimit,
  isReviewCandidate,
  pickReviewers,
  providerIdentityOf,
  type RoutingContext,
} from "../routing.js";
import type { ModelRef } from "../../provider/models.js";
import type { TeamOptions, TeamRun, TeamTask } from "../teamModel.js";
import { allPrefsDepleted } from "./depletion.js";
import { isIdle, reserveSessions, type SessionBudget } from "./sessionBudget.js";
import type { SchedulerInput, TeamAction } from "./teamActions.js";

/**
 * The reviewers to choose from: those whose provider wrote none of the branch, such as a failed
 * attempt's or an earlier stage's. Only when none of them can ever serve is the whole list used;
 * the current author is left out of either.
 */
function reviewerPrefs(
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

/** A fix turn reopens the worker's session, so it waits for a free slot like any other start. */
export function admitSendBack(
  task: TeamTask,
  action: TeamAction,
  budget: SessionBudget,
): TeamAction | null {
  const worker = task.assignee;
  if (action.type !== "send_back" || !worker) return action;
  if (budget.freeSlots < 1 || atSessionLimit(worker.profileId, budget.routing)) return null;
  reserveSessions(budget, [worker]);
  return action;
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
 * Starts the next review round of a task. A round begins with all of its reviewers together; it
 * waits for slots unless nothing else is running, in which case it starts with as many as fit.
 * A round that waits for slots holds them: new tasks do not start in the same call.
 * A run that wants no reviewers still gets the round, empty: the server's own gates run in it.
 */
export function startReviewRound(
  task: TeamTask,
  run: TeamRun,
  budget: SessionBudget,
): TeamAction | null {
  const { reviewersPerTask, routing } = run.options;
  if (reviewersPerTask === 0) {
    return { type: "start_reviews", taskId: task.id, round: task.reviewRound + 1, reviewers: [] };
  }

  const worker = task.assignee;
  if (!worker) {
    return {
      type: "mark_task",
      taskId: task.id,
      status: "escalated",
      reason: "no worker assignment recorded, so reviewers cannot be chosen",
    };
  }

  const { prefs, wrote } = reviewerPrefs(worker, task, routing.reviewers, budget.routing);
  const reviewers = pickReviewers(worker, prefs, reviewersPerTask, budget.routing);
  if (reviewers.length === 0) {
    const candidates = prefs.filter((ref) => isReviewCandidate(worker, ref, budget.routing));
    if (candidates.length === 0) {
      return {
        type: "mark_task",
        taskId: task.id,
        status: "escalated",
        reason: "no read-only reviewer on a different provider",
      };
    }
    return allPrefsDepleted(candidates, budget.routing)
      ? {
          type: "mark_task",
          taskId: task.id,
          status: "escalated",
          reason: "no reviewer with quota",
        }
      : null;
  }

  const startable =
    reviewers.length <= budget.freeSlots
      ? reviewers
      : isIdle(budget)
        ? reviewers.slice(0, budget.freeSlots)
        : [];
  if (startable.length === 0) {
    budget.reviewWaitingForSlots = true;
    return null;
  }

  reserveSessions(
    budget,
    startable.map((reviewer) => reviewer.ref),
  );
  return {
    type: "start_reviews",
    taskId: task.id,
    round: task.reviewRound + 1,
    reviewers: startable,
    ...(startable.some(({ ref }) => wrote(ref)) ? { sharedAuthorship: true as const } : {}),
  };
}
