import type { TeamTask } from "./teamModel.js";

const SHOWN_PER_TASK = 5;
const QUESTION_CHARS = 600;

/** What a task's agents left for the owner to decide; a pipeline's finished stages count too. */
export function openQuestionsOf(task: Pick<TeamTask, "result" | "pipeline" | "status">): string[] {
  if (task.status === "skipped" || task.status === "cancelled") return [];
  const stages = task.pipeline?.completedStages.map((stage) => stage.result) ?? [];
  const results = task.result === null ? stages : [task.result];
  return results
    .flatMap((result) => result.openQuestions)
    .map((question) => question.replace(/\s+/g, " ").trim())
    .filter((question) => question !== "");
}

/**
 * The open questions of a run, word for word, as the last section of its summary; empty when nobody
 * asked anything. At most five per task, so that one talkative agent does not hide the others.
 */
export function openQuestionsSection(tasks: readonly TeamTask[]): string {
  const lines = tasks.flatMap((task) => {
    const questions = openQuestionsOf(task);
    const { title } = task.planned;
    const shown = questions.slice(0, SHOWN_PER_TASK).map((question) => {
      const text =
        question.length > QUESTION_CHARS ? `${question.slice(0, QUESTION_CHARS)}…` : question;
      return `- ${title}: ${text}`;
    });
    const rest = questions.length - shown.length;
    return rest > 0 ? [...shown, `- ${title}: ${rest} more, in its thread`] : shown;
  });
  return lines.length === 0 ? "" : `## Questions the agents left open\n${lines.join("\n")}`;
}
