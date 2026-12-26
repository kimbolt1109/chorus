import type { Council, CouncilSummary } from "@chorus/core";

/** A list shows one line, so it carries no more of a question than this. */
export const COUNCIL_LIST_QUESTION_MAX = 200;

export function summarizeCouncil(council: Council): CouncilSummary {
  return {
    id: council.id,
    question: cutQuestion(council.question),
    format: council.format,
    status: council.status,
    seats: council.seats.map(({ role, model }) => ({ role, model })),
    createdAt: council.createdAt,
  };
}

/** Counts whole characters, as SQLite does, so an emoji is never cut in half. */
export function cutQuestion(question: string): string {
  const characters = [...question];
  if (characters.length <= COUNCIL_LIST_QUESTION_MAX) return question;
  return `${characters.slice(0, COUNCIL_LIST_QUESTION_MAX - 1).join("")}…`;
}
