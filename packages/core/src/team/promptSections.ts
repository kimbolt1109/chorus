import { fenced, safeUserText } from "./promptBlocks.js";
import type { PlannedTask, ReviewIssue, TaskResult } from "./teamPlan.js";

export interface CheckOutput {
  command: string;
  passed: boolean;
  tail: string;
}

const SEVERITY_ORDER: ReviewIssue["severity"][] = ["blocker", "major", "minor", "nit"];

/** Joins non-empty sections with a blank line between them. */
export function joinSections(sections: ReadonlyArray<string | null | false>): string {
  return sections
    .filter((section): section is string => typeof section === "string" && section !== "")
    .join("\n\n");
}

export function renderNumbered(items: readonly string[]): string {
  return safeUserText(items.map((item, index) => `${index + 1}. ${item}`).join("\n"));
}

export function renderTask(task: PlannedTask): string {
  const area = task.area.length > 0 ? task.area.join(", ") : "not specified";
  return joinSections([
    safeUserText(`Task ${task.id}: ${task.title}`),
    safeUserText(`Kind: ${task.kind}. Difficulty: ${task.difficulty}. Area: ${area}.`),
    `Brief:\n${safeUserText(task.brief)}`,
    `Acceptance criteria:\n${renderNumbered(task.acceptance)}`,
  ]);
}

export function renderResult(result: TaskResult): string {
  const files = result.filesChanged.length > 0 ? result.filesChanged.join(", ") : "none";
  const checks =
    result.checks.length > 0
      ? safeUserText(
          result.checks
            .map(
              (check) =>
                `- ${check.command}: ${check.passed ? "passed" : "failed"}${check.note ? ` (${check.note})` : ""}`,
            )
            .join("\n"),
        )
      : "- none reported";
  const questions =
    result.openQuestions.length > 0
      ? `Open questions:\n${safeUserText(result.openQuestions.map((question) => `- ${question}`).join("\n"))}`
      : "Open questions: none";
  return joinSections([
    `Summary: ${safeUserText(result.summary)}`,
    `Files changed: ${safeUserText(files)}`,
    `Checks reported:\n${checks}`,
    questions,
  ]);
}

/** Issues from blocker to nit; equal severities keep their given order. */
export function sortIssues(issues: readonly ReviewIssue[]): ReviewIssue[] {
  return [...issues].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
}

export function renderIssues(issues: readonly ReviewIssue[]): string {
  return renderNumbered(
    sortIssues(issues).map((issue) => {
      const location =
        issue.file === undefined
          ? ""
          : ` ${issue.file}${issue.line === undefined ? "" : `:${issue.line}`}`;
      return `[${issue.severity}]${location} - ${issue.description}`;
    }),
  );
}

export function renderCheckOutput(check: CheckOutput): string {
  const outcome = check.passed ? "passed" : "FAILED";
  const tail = check.tail.trim() === "" ? "(no output)" : check.tail.trimEnd();
  return `Check command \`${check.command}\` ${outcome}. Last output:\n${fenced(tail, "text")}`;
}
