import { createHash } from "node:crypto";

import type { RunEvidence, TaskEvidence, TeamRun, TeamTask } from "@chorus/core";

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
    tasks: tasks.map(toTaskEvidence),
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
 * Whether a task passed the first time: every reviewer of round one passed it with a high enough
 * score, and Uriel's own check did not fail. Null when round one never finished.
 */
export function passedFirstTime(run: TeamRun, task: TeamTask): boolean | null {
  const first = task.verdicts.filter((verdict) => verdict.round === 1);
  if (first.length === 0) return null;
  const reviewed = first.every(
    (verdict) => verdict.decision === "pass" && verdict.score >= run.options.passScore,
  );
  return reviewed && firstCheck(task)?.passed !== false;
}

function firstCheck(task: TeamTask) {
  return task.checks?.find((check) => check.round === 1) ?? null;
}

function toTaskEvidence(task: TeamTask): TaskEvidence {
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
    firstReviewPassed:
      first.length === 0 ? null : first.every((verdict) => verdict.decision === "pass"),
    check:
      check === null ? null : { command: check.command, passed: check.passed, tail: check.tail },
    escalation: task.escalation,
  };
}
