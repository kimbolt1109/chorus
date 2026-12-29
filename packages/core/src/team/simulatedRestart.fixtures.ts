import type { TeamTask } from "./teamModel.js";

/** Several attempts at once live in memory only, so nothing of them is left after a restart. */
export function losesItsWork(task: TeamTask): boolean {
  const { status, planned } = task;
  if (status === "awaiting_judge" || status === "judging") return true;
  const isOneOfSeveral = ["best_of_n", "debate"].includes(planned.topology) && !isAlone(task);
  return status === "running" && isOneOfSeveral;
}

/** Whether a task of several attempts has got to the one that was chosen, or that carries it out. */
function isAlone({ approach, reviewRound }: TeamTask): boolean {
  return approach !== undefined || reviewRound > 0;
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
      if (task.planned.topology === "pipeline") return pipelineAgain(task);
      return isFixOfChosen(task) ? { ...task, status: "reviewed" } : startOver(task);
    case "awaiting_judge":
    case "judging":
      return startOver(task);
    default:
      return task;
  }
}

function isFixOfChosen({ planned, reviewRound }: TeamTask): boolean {
  return planned.topology !== "solo" && reviewRound > 0;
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
