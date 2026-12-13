import type { Council } from "@chorus/core";

import { useOpenNewTeamRun } from "@/features/shell/creation/useNewTeamRunOpener";

import { decisionGoalText } from "./councilActions";

/**
 * "Start a team run": opens the New team run window in the council's project, with the question
 * and the decision as the goal and the last run's team, to change before it starts.
 */
export function useStartTeamRun(council: Council) {
  const openNewTeamRun = useOpenNewTeamRun();

  function start() {
    const goal = decisionGoalText(council);
    const projectId = council.projectId;
    if (goal === null || projectId === null || openNewTeamRun === null) return;
    openNewTeamRun({ projectId, goal });
  }

  return { start, starting: false };
}
