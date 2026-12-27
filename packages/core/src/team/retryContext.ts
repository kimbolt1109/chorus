import type { ModelRef } from "../provider/models.js";
import { endOfText } from "./evenShare.js";
import { safeUserText } from "./promptBlocks.js";
import { joinSections, renderCheckOutput, renderIssues } from "./promptSections.js";
import { mergeIssues } from "./review.js";
import { isSameModelRef } from "./scheduling/modelRefs.js";
import type { PriorAttempt, TeamTask } from "./teamModel.js";

/** What a worker left behind in words. */
export type LastWords = Pick<PriorAttempt, "lastWords" | "openTodos">;

/** All that is quoted of a failed worker, its open to-dos included. */
export const LAST_WORDS_CHARS = 1_500;
const TODO_CHARS = 500;

/**
 * What a failed task knows that its next attempt should; `left` is what its worker said last. An
 * attempt that ended before any review, check or word keeps what the one before it learned.
 */
export function priorAttemptOf(task: TeamTask, left: LastWords | null = null): PriorAttempt {
  const reviewed = Math.max(0, ...task.verdicts.map((verdict) => verdict.round));
  const latest = task.verdicts.filter((verdict) => verdict.round === reviewed);
  const issues = latest.length > 0 ? mergeIssues(latest) : (task.priorAttempt?.issues ?? []);
  const check = task.checks?.at(-1) ?? task.priorAttempt?.check;
  const { lastWords, openTodos } = left ?? task.priorAttempt ?? {};
  return {
    reason: task.escalation ?? "The attempt did not finish",
    issues,
    ...(check === undefined ? {} : { check }),
    ...(lastWords === undefined ? {} : { lastWords }),
    ...(openTodos === undefined ? {} : { openTodos }),
  };
}

/** The brief of a retried task's worker. `continued`: its folder is on the earlier attempt's branch. */
export function briefAfterFailure(
  brief: string,
  prior: PriorAttempt | undefined,
  continued: boolean,
): string {
  if (prior === undefined) return brief;
  return joinSections([
    brief,
    `An earlier attempt at this task failed:\n${safeUserText(prior.reason)}`,
    continued ? whatWasCarried(prior) : null,
    prior.issues.length === 0
      ? null
      : `Reviewers reported these issues. Make sure each is fixed:\n${renderIssues(prior.issues)}`,
    prior.check === undefined ? null : renderCheckOutput(prior.check),
    renderLastWords(prior),
  ]);
}

function renderLastWords({ lastWords = "", openTodos = [] }: LastWords): string | null {
  const todos: string[] = [];
  let left = TODO_CHARS;
  for (const todo of openTodos) {
    const line = `- ${todo.replace(/\s+/g, " ").trim()}`;
    left -= line.length + 1;
    if (left < 0) break;
    todos.push(line);
  }
  const words = endOfText(lastWords, LAST_WORDS_CHARS - (TODO_CHARS - Math.max(0, left)));
  return joinSections([
    words === "" ? null : `The earlier worker's last words, not checked:\n${safeUserText(words)}`,
    todos.length === 0 ? null : `Its open to-dos:\n${safeUserText(todos.join("\n"))}`,
  ]);
}

function whatWasCarried(prior: PriorAttempt): string {
  return prior.uncommittedLeft === true
    ? "Only what an earlier attempt committed on its branch is in this folder; the rest of its work was not carried over."
    : "Its work is already in this folder. Continue from it; do not start over.";
}

/**
 * Who a review round still needs. A round that lost a reviewer keeps the verdicts it got, so of the
 * ones picked again only as many as are missing are asked, and none who has answered.
 */
export function reviewersStillNeeded<T extends { ref: ModelRef }>(
  task: TeamTask,
  round: number,
  picked: readonly T[],
  wanted: number,
): T[] {
  const answered = task.verdicts.filter((verdict) => verdict.round === round);
  if (answered.length === 0) return [...picked];
  return picked
    .filter((entry) => !answered.some((verdict) => isSameModelRef(verdict.reviewer, entry.ref)))
    .slice(0, Math.max(0, wanted - answered.length));
}
