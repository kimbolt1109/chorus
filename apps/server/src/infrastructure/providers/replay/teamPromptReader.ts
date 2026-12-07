const GOAL_SECTION = /Goal:\n([\s\S]*?)(?:\n\n|$)/;
const TASK_LINE = /^Task ([a-z0-9][a-z0-9-]{0,39}): /m;
const PIPELINE_STAGE_LINE = /^Pipeline stage \d+ of \d+: .*\(([a-z0-9][a-z0-9-]{0,39})\)$/m;
const LABELS_LINE = /^Valid labels for "winner": (.+)\.$/m;
const CANDIDATE_LINE = /^(?:Candidate|Proposal) (\S+)$/m;

/** The goal a conductor or worker prompt states; the whole prompt when it states none. */
export function extractGoal(prompt: string): string {
  const section = GOAL_SECTION.exec(prompt)?.[1];
  return (section ?? prompt).trim();
}

/** Id of the task a worker or reviewer prompt names on its "Task <id>: <title>" line. */
export function extractTaskId(prompt: string): string | null {
  return TASK_LINE.exec(prompt)?.[1] ?? null;
}

/** Id of the stage a pipeline worker prompt names on its "Pipeline stage X of Y: ... (<id>)" line. */
export function extractPipelineStageId(prompt: string): string | null {
  return PIPELINE_STAGE_LINE.exec(prompt)?.[1] ?? null;
}

/** First candidate label a judge prompt offers, from its valid-labels line or its first heading. */
export function extractFirstLabel(prompt: string): string | null {
  const listed = LABELS_LINE.exec(prompt)?.[1];
  const first = listed?.split(",")[0]?.trim();
  if (first !== undefined && first !== "") return first;
  return CANDIDATE_LINE.exec(prompt)?.[1] ?? null;
}
