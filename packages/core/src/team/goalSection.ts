import { safeUserText } from "./promptBlocks.js";

/** The agents that act on one task of the run; each is told how the goal applies to it. */
export type GoalReader = "worker" | "reviewer" | "judge" | "fixer" | "resolver" | "helper";

const NOTES: Record<GoalReader, string> = {
  worker: "Other agents handle the other tasks, but a limit or rule it states binds your work too.",
  reviewer:
    "This task is only one part of it, so work that belongs to another task is not missing here. A limit or rule it states binds this change too: breaking one is a blocker.",
  judge:
    "The candidates attempted only one task of it. A limit or rule it states binds them too: do not prefer one that breaks it.",
  fixer: "Other agents handle the other tasks, but a limit or rule it states binds your fixes too.",
  resolver:
    "The conflict belongs to one task of it. A limit or rule it states binds your resolution too.",
  helper:
    "Other agents handle the other tasks, but a limit or rule it states binds your answer too: do not advise breaking it.",
};

/** The run's goal, whole and word for word, so a limit written there reaches every agent. */
export function renderGoal(goal: string, reader: GoalReader): string {
  return `Overall goal of the run, word for word. ${NOTES[reader]}\n${safeUserText(goal)}`;
}
