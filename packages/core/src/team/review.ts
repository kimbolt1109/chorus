import type { TeamOptions } from "./teamModel.js";
import type { ReviewIssue, ReviewVerdict, VerdictBlock } from "./teamPlan.js";

export type ReviewOutcome =
  | { outcome: "passed" }
  | { outcome: "changes_requested"; issues: ReviewIssue[] }
  | { outcome: "escalated"; reason: string };

const SEVERITY_RANK: Record<ReviewIssue["severity"], number> = {
  blocker: 0,
  major: 1,
  minor: 2,
  nit: 3,
};

function issueKey(issue: ReviewIssue): string {
  const description = issue.description.toLowerCase().replace(/\s+/g, " ").trim();
  return JSON.stringify([issue.severity, issue.file ?? null, issue.line ?? null, description]);
}

/** Orders optional values ascending, with a missing value after every present one. */
function compareOptional<T extends string | number>(first: T | undefined, second: T | undefined) {
  if (first === second) return 0;
  if (first === undefined) return 1;
  if (second === undefined) return -1;
  return first < second ? -1 : 1;
}

function compareIssues(first: ReviewIssue, second: ReviewIssue): number {
  return (
    SEVERITY_RANK[first.severity] - SEVERITY_RANK[second.severity] ||
    compareOptional(first.file, second.file) ||
    compareOptional(first.line, second.line)
  );
}

/** Union of every reviewer's issues without repeats, most severe first. */
export function mergeIssues(verdicts: VerdictBlock[]): ReviewIssue[] {
  const unique = new Map<string, ReviewIssue>();
  for (const verdict of verdicts) {
    for (const issue of verdict.issues) {
      const key = issueKey(issue);
      if (!unique.has(key)) unique.set(key, issue);
    }
  }
  return [...unique.values()].sort(compareIssues);
}

function countIssues(count: number, label: string): string {
  return `${count} ${label} ${count === 1 ? "issue" : "issues"}`;
}

export function decideReview(
  verdicts: ReviewVerdict[],
  round: number,
  options: Pick<TeamOptions, "passScore" | "maxReviewRounds">,
): ReviewOutcome {
  const current = verdicts.filter((verdict) => verdict.round === round);
  if (current.length === 0) return { outcome: "passed" };

  const issues = mergeIssues(current);
  const blockers = issues.filter((issue) => issue.severity === "blocker").length;
  const majors = issues.filter((issue) => issue.severity === "major").length;
  const lowestScore = Math.min(...current.map((verdict) => verdict.score));
  const approved =
    current.every((verdict) => verdict.decision === "pass") &&
    lowestScore >= options.passScore &&
    blockers === 0 &&
    majors === 0;
  if (approved) return { outcome: "passed" };

  if (round >= options.maxReviewRounds) {
    const remaining =
      blockers + majors === 0
        ? `the lowest score was ${lowestScore} and a pass needs ${options.passScore}`
        : `${countIssues(blockers, "blocker")} and ${countIssues(majors, "major")} remain`;
    return {
      outcome: "escalated",
      reason: `Review did not pass after ${round} of ${options.maxReviewRounds} rounds; ${remaining}`,
    };
  }
  // Every rejection has to reach the worker with a reason, and another reviewer's nit is not one. A
  // "fail" that lists issues has given its own; an empty list, or a "pass" held back by its score
  // with nothing serious listed, has not.
  const silent = current.filter(
    (verdict) =>
      verdict.issues.length === 0 ||
      (verdict.decision === "pass" &&
        !verdict.issues.some(
          (issue) => issue.severity === "blocker" || issue.severity === "major",
        )),
  );
  const reasons = verdictReasons(silent, options.passScore);
  return { outcome: "changes_requested", issues: [...reasons, ...issues].sort(compareIssues) };
}

function verdictReasons(verdicts: ReviewVerdict[], passScore: number): ReviewIssue[] {
  return verdicts
    .filter((verdict) => verdict.decision !== "pass" || verdict.score < passScore)
    .map((verdict) => ({
      severity: "major" as const,
      description: `A reviewer scored this ${verdict.score} (a pass needs ${passScore} or more) and decided "${verdict.decision}": ${verdict.summary}`,
    }));
}
