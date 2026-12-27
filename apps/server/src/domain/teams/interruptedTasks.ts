import {
  isNoChangeVerdict,
  isReviewCandidate,
  type RoutingContext,
  type TeamTask,
} from "@chorus/core";

/** A task whose turn restarts cut off this often, with nothing finished between, waits for the owner. */
const MAX_RESTARTS = 3;

export interface RestartContext {
  reviewersPerTask: number;
  routing: RoutingContext;
  /** Whether the folder still holds exactly what the reviewers of the last round judged. */
  reviewStands: boolean;
}

/**
 * What a task becomes when Uriel starts again. Null leaves it as it is; "start_over" means a new
 * worker has to go on from what the last one left, which must be saved first.
 */
export function afterRestart(
  task: TeamTask,
  context: RestartContext,
): TeamTask | "start_over" | null {
  if (context.reviewersPerTask > 0 && needsFreshReview(task, context.routing)) {
    return { ...task, status: "awaiting_review" };
  }
  switch (task.status) {
    case "running":
    case "awaiting_judge":
    case "judging":
      return afterCutOff({ ...task, restarts: (task.restarts ?? 0) + 1 });
    case "in_review":
      return reviewAgain(task, context.reviewStands);
    case "merging":
      return { ...task, status: "passed" };
    default:
      return null;
  }
}

function afterCutOff(task: TeamTask & { restarts: number }): TeamTask | "start_over" {
  const pipeline = task.planned.topology === "pipeline" && task.status === "running";
  if (task.restarts < MAX_RESTARTS) return pipeline ? resumePipelineTask(task) : "start_over";
  return {
    ...(pipeline ? resumePipelineTask(task) : task),
    assignee: task.assignee,
    status: "escalated",
    escalation: `Uriel stopped ${task.restarts} times while this task was being worked on, so it waits for you. Retry it to go on.`,
  };
}

/** The same round once more. Verdicts that are in are kept when they are about the same files. */
function reviewAgain(task: TeamTask, reviewStands: boolean): TeamTask {
  const priorRound = Math.max(0, task.reviewRound - 1);
  return {
    ...task,
    status: "awaiting_review",
    reviewPanel: undefined,
    reviewRound: priorRound,
    verdicts: reviewStands
      ? task.verdicts
      : task.verdicts.filter((verdict) => verdict.round <= priorRound),
  };
}

/**
 * A pipeline task interrupted mid-stage resumes at the stage it was running. When interrupted
 * during a post-stage review send-back, it preserves the final stage thread and returns to
 * `reviewed` so the scheduler re-dispatches the fix turn rather than skipping straight back into
 * review.
 */
function resumePipelineTask(task: TeamTask): TeamTask {
  const progress = task.pipeline;
  const stageIndex = progress?.completedStages.length ?? 0;
  const totalStages = task.planned.stages?.length ?? 0;
  if (task.reviewRound > 0 || (totalStages > 0 && stageIndex >= totalStages)) {
    return {
      ...task,
      status: "reviewed",
      activeThreadId: task.activeThreadId ?? progress?.completedStages.at(-1)?.threadId ?? null,
      escalation: null,
    };
  }
  return {
    ...task,
    status: "ready",
    assignee: stageIndex === 0 ? task.assignee : null,
    activeThreadId: null,
    escalation: null,
    ...(progress === undefined ? {} : { pipeline: { ...progress, currentStageIndex: stageIndex } }),
  };
}

function needsFreshReview(task: TeamTask, routing: RoutingContext): boolean {
  if (task.status !== "reviewed" && task.status !== "passed" && task.status !== "merging") {
    return false;
  }
  const worker = task.assignee;
  const verdicts = task.verdicts.filter(({ round }) => round === task.reviewRound);
  return (
    worker === null ||
    verdicts.length === 0 ||
    verdicts.some(
      (verdict) =>
        !isNoChangeVerdict(verdict) &&
        (!verdict.independent || !isReviewCandidate(worker, verdict.reviewer, routing)),
    )
  );
}
