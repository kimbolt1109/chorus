import type { TeamTask } from "./teamModel.js";

/**
 * The accounts whose agents wrote on the branch under review. A task saved before writers were
 * recorded names the authors of its finished stages.
 */
export function branchWriters(task: TeamTask): string[] {
  return (
    task.branchAuthors ??
    (task.pipeline?.completedStages ?? []).map((stage) => stage.assignee.profileId)
  );
}
