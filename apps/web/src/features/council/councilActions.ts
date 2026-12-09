import type { Council, Group } from "@chorus/core";

import { bulletLines } from "./councilView";

/** The goal of a team run started from a decision: the question, the decision and what follows. */
export function decisionGoalText(council: Council): string | null {
  const record = council.decision;
  if (record === null) return null;
  const { recommendation, reasons, openQuestions, nextSteps } = record.block;
  const lines = [
    "Carry out the decision a council of models reached.",
    "",
    `Question: ${council.question.trim()}`,
    "",
    `Decision: ${recommendation}`,
  ];
  if (reasons.length > 0) lines.push("", "Reasons:", ...bulletLines(reasons));
  if (nextSteps.length > 0) lines.push("", "Next steps:", ...bulletLines(nextSteps));
  if (openQuestions.length > 0) lines.push("", "Open questions:", ...bulletLines(openQuestions));
  return lines.join("\n");
}

/** The group a team run from this council uses: the council's own, else the default group. */
export function teamGroupFor(
  council: Council,
  groups: readonly Group[],
  defaultGroupId: string | null,
): Group | undefined {
  return (
    groups.find((group) => group.id === council.groupId) ??
    groups.find((group) => group.id === defaultGroupId)
  );
}

/** Why "Start a team run" and "Save as ADR" are unavailable, or null when they are available. */
export function projectActionBlocker(council: Council): string | null {
  return council.projectId === null
    ? "A team run and an ADR need a project. This council has none."
    : null;
}
