import type { ModelRef } from "../provider/models.js";
import { safeUserText } from "./promptBlocks.js";
import { joinSections, renderCheckOutput, renderIssues } from "./promptSections.js";
import { mergeIssues } from "./review.js";
import { isSameModelRef } from "./scheduling/modelRefs.js";
import type { PriorAttempt, TeamTask } from "./teamModel.js";

/**
 * What a failed task knows that its next attempt should. An attempt that ended before any review or
 * check keeps what the one before it learned.
 */
export function priorAttemptOf(task: TeamTask): PriorAttempt {
  const reviewed = Math.max(0, ...task.verdicts.map((verdict) => verdict.round));
  const latest = task.verdicts.filter((verdict) => verdict.round === reviewed);
  const issues = latest.length > 0 ? mergeIssues(latest) : (task.priorAttempt?.issues ?? []);
  const check = task.checks?.at(-1) ?? task.priorAttempt?.check;
  return {
    reason: task.escalation ?? "The attempt did not finish",
    issues,
    ...(check === undefined ? {} : { check }),
  };
}

/** The brief of a retried task's worker. `continued`: its folder holds the earlier attempt's work. */
export function briefAfterFailure(
  brief: string,
  prior: PriorAttempt | undefined,
  continued: boolean,
): string {
  if (prior === undefined) return brief;
  return joinSections([
    brief,
    `An earlier attempt at this task failed:\n${safeUserText(prior.reason)}`,
    continued ? "Its work is already in this folder. Continue from it; do not start over." : null,
    prior.issues.length === 0
      ? null
      : `Reviewers reported these issues. Make sure each is fixed:\n${renderIssues(prior.issues)}`,
    prior.check === undefined ? null : renderCheckOutput(prior.check),
  ]);
}

/**
 * Who a review round still needs. A round that lost a reviewer keeps the verdicts it got, so of the
 * ones picked again only as many as are missing are asked, and none who has answered.
 */
export function reviewersStillNeeded<T extends { ref: ModelRef }>(
  task: TeamTask,
  round: number,
  picked: readonly T[],
  wanted: number,
): T[] {
  const answered = task.verdicts.filter((verdict) => verdict.round === round);
  if (answered.length === 0) return [...picked];
  return picked
    .filter((entry) => !answered.some((verdict) => isSameModelRef(verdict.reviewer, entry.ref)))
    .slice(0, Math.max(0, wanted - answered.length));
}
