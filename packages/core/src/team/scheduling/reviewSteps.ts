import { reviewersStillNeeded } from "../retryContext.js";
import { decideReview } from "../review.js";
import { atSessionLimit, isReviewCandidate } from "../routing.js";
import type { TeamOptions, TeamRun, TeamTask } from "../teamModel.js";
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

  const { prefs, wrote } = reviewerPrefs(worker, task, routing.reviewers, budget.routing);
  const answered = task.verdicts.filter((verdict) => verdict.round === round).length;
  const others = reviewersStillNeeded(
    task,
    round,
    prefs.map((ref) => ({ ref })),
    prefs.length + answered,
  ).map(({ ref }) => ref);
  const wanted = Math.max(0, reviewersPerTask - answered);
  const { ready, waiting } = pickPanel(worker, others, wanted, budget.routing);
  if (ready.length === 0 && waiting.length === 0 && answered === 0) {
    const candidates = prefs.filter((ref) => isReviewCandidate(worker, ref, budget.routing));
    return escalate(
      candidates.length === 0
        ? "no read-only reviewer on a different provider"
        : "no reviewer with quota",
    );
  }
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
