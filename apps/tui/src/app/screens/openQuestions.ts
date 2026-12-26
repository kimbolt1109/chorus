import type { TeamTask } from "@chorus/core";

import { wrapText } from "@/ui/ansi.js";

const MAX_PER_TASK = 5;
/** The detail column does not scroll, and the task list below still has to be seen. */
const MAX_LINES = 12;
const MAX_LINES_PER_QUESTION = 6;

function questionLines(question: string, width: number): string[] {
  const rows = wrapText(question.trim(), width - 4);
  const shown = rows.slice(0, MAX_LINES_PER_QUESTION);
  if (rows.length > shown.length) shown[shown.length - 1] = "…";
  return shown.map((row, index) => `${index === 0 ? "  · " : "    "}${row}`);
}

/** What the workers of a run left for the owner to decide, or nothing when they asked nothing. */
export function openQuestionLines(tasks: readonly TeamTask[], width: number): string[] {
  const lines: string[] = [];
  let left = 0;
  for (const task of tasks) {
    const questions = (task.result?.openQuestions ?? []).filter((text) => text.trim() !== "");
    let title = [`  ${task.planned.title}`];
    questions.forEach((question, index) => {
      const block = [...title, ...questionLines(question, width)];
      const isFull = lines.length > 0 && lines.length + block.length > MAX_LINES;
      if (index >= MAX_PER_TASK || isFull) {
        left += 1;
        return;
      }
      lines.push(...block);
      title = [];
    });
  }
  if (lines.length === 0) return [];
  if (left > 0) lines.push(`  … ${left} more, in the workers' threads`);
  return ["Questions from workers:", ...lines, ""];
}
