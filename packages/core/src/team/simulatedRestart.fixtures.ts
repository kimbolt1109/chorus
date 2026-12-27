import type { TeamTask } from "./teamModel.js";

/** Several attempts at once live in memory only, so nothing of them is left after a restart. */
export function losesItsWork({ status, planned }: TeamTask): boolean {
  if (status === "awaiting_judge" || status === "judging") return true;
  return status === "running" && ["best_of_n", "debate"].includes(planned.topology);
}

/** What the server makes of a task when Uriel stops in the middle of a run and starts again. */
export function afterRestart(task: TeamTask): TeamTask {
  switch (task.status) {
    case "in_review":
      // The panel is gone; the verdicts that are in stay, and so does the time it waits for.
      return {
        ...task,
        status: "awaiting_review",
        reviewPanel: undefined,
        reviewRound: task.reviewRound - 1,
      };
    case "merging":
      return { ...task, status: "passed" };
    case "running":
      return task.planned.topology === "pipeline" ? pipelineAgain(task) : startOver(task);
    case "awaiting_judge":
    case "judging":
      return startOver(task);
    default:
      return task;
  }
}

function pipelineAgain(task: TeamTask): TeamTask {
  if (task.reviewRound > 0) return { ...task, status: "reviewed" };
  const isFirst = (task.pipeline?.completedStages.length ?? 0) === 0;
  return { ...task, status: "ready", assignee: isFirst ? task.assignee : null };
}

function startOver(task: TeamTask): TeamTask {
  const branch = losesItsWork(task) ? {} : { branch: "team/kept", baseRef: "r" };
  return {
    ...task,
    status: "ready",
    attempts: 0,
    reviewRound: 0,
    verdicts: [],
    priorAttempt: { reason: "Uriel stopped", issues: [], ...branch },
  };
}
