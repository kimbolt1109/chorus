import type { TeamTask } from "@chorus/core";

import { wrapText } from "@/ui/ansi.js";

const MAX_PER_TASK = 5;
const MAX_LINES = 12;
const MAX_LINES_PER_QUESTION = 6;
/** The heading, the line that counts the rest, and an empty line at the end. */
const FRAME_LINES = 3;
/** A task's title and one question of two lines. With less room only the number is shown. */
const MIN_LINES = 3;

function questionLines(question: string, width: number, maxLines: number): string[] {
  const rows = wrapText(question.trim(), width - 4);
  const shown = rows.slice(0, maxLines);
  if (rows.length > shown.length) shown[shown.length - 1] = "…";
  return shown.map((row, index) => `${index === 0 ? "  · " : "    "}${row}`);
}

/**
 * What the workers of a run left for the owner to decide, or nothing when they asked nothing. The
 * detail column does not scroll, so the block takes at most `room` lines. When that is too little to
 * show a question, a single line says how many there are.
 */
export function openQuestionLines(
  tasks: readonly TeamTask[],
  width: number,
  room: number,
): string[] {
  const asked = tasks.map((task) => ({
    title: task.planned.title,
    questions: (task.result?.openQuestions ?? []).filter((text) => text.trim() !== ""),
  }));
  const count = asked.reduce((sum, { questions }) => sum + questions.length, 0);
  if (count === 0) return [];
  const maxLines = Math.min(MAX_LINES, room - FRAME_LINES);
  if (maxLines < MIN_LINES) return [`Questions from workers: ${count}, in the workers' threads`];

  const lines: string[] = [];
  let left = 0;
  for (const { title, questions } of asked) {
    let heading = [`  ${title}`];
    questions.forEach((question, index) => {
      const perQuestion = Math.min(MAX_LINES_PER_QUESTION, maxLines - 1);
      const block = [...heading, ...questionLines(question, width, perQuestion)];
      if (index >= MAX_PER_TASK || lines.length + block.length > maxLines) {
        left += 1;
        return;
      }
      lines.push(...block);
      heading = [];
    });
  }
  if (left > 0) lines.push(`  … ${left} more, in the workers' threads`);
  return ["Questions from workers:", ...lines, ""];
}
