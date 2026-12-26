import { createHash } from "node:crypto";

import {
  decideReview,
  type RunEvidence,
  type TaskEvidence,
  type TeamRun,
  type TeamTask,
} from "@chorus/core";

/** Reads what happened out of the stored run, so a lesson never rests on an agent's own summary. */
export function collectEvidence(
  run: TeamRun,
  tasks: readonly TeamTask[],
  projectName: string,
): RunEvidence {
  return {
    goal: run.goal,
    projectName,
    userFeedback: run.feedback,
    tasks: tasks.map((task) => toTaskEvidence(run, task)),
  };
}

/** Changes when the evidence does, so the same run is looked at again only after something new. */
export function evidenceKey(evidence: RunEvidence): string {
  const facts = {
    feedback: evidence.userFeedback,
    tasks: evidence.tasks.map((task) => [
      task.id,
      task.firstReviewPassed,
      task.check?.passed ?? null,
      task.firstIssues.map((issue) => issue.description),
    ]),
  };
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 16);
}

/**
 * True when the check already failed on the commit the run started from. It then says nothing about
 * any task, and one broken test would otherwise make every side of every trial score zero.
 */
export function failedOnBase(run: TeamRun): boolean {
  return run.baseCheck?.passed === false;
}

/**
 * Whether a task passed the first time: the review gate let round one through, and Uriel's own
 * check did not fail. A run that wants no reviewers goes by the check. Null when round one never
 * finished, and in a run whose check failed before it started, which scores no lesson.
 */
export function passedFirstTime(run: TeamRun, task: TeamTask): boolean | null {
  if (failedOnBase(run)) return null;
  const unreviewed = run.options.reviewersPerTask === 0 ? true : null;
  const reviewed = firstRoundPassed(run, task) ?? unreviewed;
  return reviewed === null ? null : reviewed && firstCheck(task)?.passed !== false;
}

/** The engine's own review decision for round one, so trials never disagree with the run. */
function firstRoundPassed(run: TeamRun, task: TeamTask): boolean | null {
  if (!task.verdicts.some((verdict) => verdict.round === 1)) return null;
  return decideReview(task.verdicts, 1, run.options).outcome === "passed";
}

function firstCheck(task: TeamTask) {
  return task.checks?.find((check) => check.round === 1) ?? null;
}

function toTaskEvidence(run: TeamRun, task: TeamTask): TaskEvidence {
  const first = task.verdicts.filter((verdict) => verdict.round === 1);
  const check = firstCheck(task);
  return {
    id: task.planned.id,
    title: task.planned.title,
    kind: task.planned.kind,
    difficulty: task.planned.difficulty,
    topology: task.planned.topology,
    status: task.status,
    reviewRounds: task.reviewRound,
    firstIssues: first.flatMap((verdict) => verdict.issues),
    firstReviewPassed: firstRoundPassed(run, task),
    check:
      check === null || failedOnBase(run)
        ? null
        : { command: check.command, passed: check.passed, tail: check.tail },
    escalation: task.escalation,
  };
}
