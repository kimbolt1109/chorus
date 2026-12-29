import { describe, expect, it } from "vitest";

import { decideReview, isNoChangeVerdict, mergeIssues, noChangeVerdict } from "./review.js";
import { GEMINI, reviewVerdict } from "./team.fixtures.js";
import type { ReviewIssue, VerdictBlock } from "./teamPlan.js";

const OPTIONS = { passScore: 80, maxReviewRounds: 3 };

function block(issues: ReviewIssue[]): VerdictBlock {
  return { decision: "fail", score: 40, summary: "Needs work.", issues };
}

describe("mergeIssues", () => {
  it("drops an issue two reviewers both raised", () => {
    const issue: ReviewIssue = { severity: "major", file: "a.ts", line: 3, description: "Leaks." };
    expect(mergeIssues([block([issue]), block([{ ...issue }])])).toEqual([issue]);
  });

  it("treats case and extra whitespace in the description as the same issue", () => {
    const merged = mergeIssues([
      block([{ severity: "minor", file: "a.ts", line: 1, description: "Missing  null check" }]),
      block([{ severity: "minor", file: "a.ts", line: 1, description: " missing null\tCHECK " }]),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.description).toBe("Missing  null check");
  });

  it("keeps issues that differ in severity, file or line", () => {
    const base: ReviewIssue = { severity: "major", file: "a.ts", line: 1, description: "Bug." };
    const merged = mergeIssues([
      block([
        base,
        { ...base, severity: "minor" },
        { ...base, file: "b.ts" },
        { ...base, line: 2 },
        { severity: "major", description: "Bug." },
      ]),
    ]);
    expect(merged).toHaveLength(5);
  });

  it("sorts blocker before major before minor before nit", () => {
    const merged = mergeIssues([
      block([
        { severity: "nit", description: "d" },
        { severity: "blocker", description: "a" },
        { severity: "minor", description: "c" },
        { severity: "major", description: "b" },
      ]),
    ]);
    expect(merged.map((issue) => issue.severity)).toEqual(["blocker", "major", "minor", "nit"]);
  });

  it("sorts equal severities by file and then by line", () => {
    const merged = mergeIssues([
      block([
        { severity: "major", file: "b.ts", line: 1, description: "one" },
        { severity: "major", file: "a.ts", line: 9, description: "two" },
        { severity: "major", file: "a.ts", line: 2, description: "three" },
      ]),
    ]);
    expect(merged.map((issue) => issue.description)).toEqual(["three", "two", "one"]);
  });

  it("places issues without a file or line after those with one", () => {
    const merged = mergeIssues([
      block([
        { severity: "major", description: "general" },
        { severity: "major", file: "a.ts", description: "file only" },
        { severity: "major", file: "a.ts", line: 4, description: "exact" },
      ]),
    ]);
    expect(merged.map((issue) => issue.description)).toEqual(["exact", "file only", "general"]);
  });

  it("returns an empty list when no reviewer raised anything", () => {
    expect(mergeIssues([])).toEqual([]);
    expect(mergeIssues([block([])])).toEqual([]);
  });
});

describe("decideReview", () => {
  it("passes when no verdict belongs to the round", () => {
    expect(decideReview([], 1, OPTIONS)).toEqual({ outcome: "passed" });
    expect(decideReview([reviewVerdict("a", 1, { decision: "fail" })], 2, OPTIONS)).toEqual({
      outcome: "passed",
    });
  });

  it("passes when every reviewer passes with a score at or above the threshold", () => {
    const verdicts = [
      reviewVerdict("a", 1, { score: 80 }),
      reviewVerdict("a", 1, { score: 95, reviewer: GEMINI }),
    ];
    expect(decideReview(verdicts, 1, OPTIONS)).toEqual({ outcome: "passed" });
  });

  it("requests changes when any reviewer fails", () => {
    const issue: ReviewIssue = { severity: "major", file: "a.ts", description: "Wrong." };
    const verdicts = [
      reviewVerdict("a", 1),
      reviewVerdict("a", 1, { decision: "fail", score: 50, issues: [issue], reviewer: GEMINI }),
    ];
    expect(decideReview(verdicts, 1, OPTIONS)).toEqual({
      outcome: "changes_requested",
      issues: [issue],
    });
  });

  it("requests changes when the lowest score is under the threshold", () => {
    const verdicts = [reviewVerdict("a", 1, { score: 79 }), reviewVerdict("a", 1, { score: 99 })];
    expect(decideReview(verdicts, 1, OPTIONS).outcome).toBe("changes_requested");
  });

  it("requests changes when a passing verdict carries a blocker", () => {
    const blocker: ReviewIssue = { severity: "blocker", description: "Data loss." };
    const verdicts = [reviewVerdict("a", 1, { issues: [blocker] })];
    expect(decideReview(verdicts, 1, OPTIONS)).toEqual({
      outcome: "changes_requested",
      issues: [blocker],
    });
  });

  it("requests changes when a passing verdict carries a major issue", () => {
    const major: ReviewIssue = { severity: "major", file: "a.ts", description: "No test." };
    const verdicts = [reviewVerdict("a", 1, { issues: [major] })];
    expect(decideReview(verdicts, 1, OPTIONS)).toEqual({
      outcome: "changes_requested",
      issues: [major],
    });
  });

  it("says why a round failed when no reviewer named a blocker or major issue", () => {
    const nit: ReviewIssue = { severity: "nit", description: "Name." };
    const verdicts = [
      reviewVerdict("a", 1, { score: 78, summary: "Edge case untested.", issues: [nit] }),
    ];
    const outcome = decideReview(verdicts, 1, OPTIONS);
    expect(outcome.outcome).toBe("changes_requested");
    if (outcome.outcome !== "changes_requested") return;
    expect(outcome.issues.map((issue) => issue.severity)).toEqual(["major", "nit"]);
    expect(outcome.issues[0]?.description).toBe(
      'A reviewer scored this 78 (a pass needs 80 or more) and decided "pass": Edge case untested.',
    );
  });

  it("says why when a reviewer failed the work without listing an issue", () => {
    const verdicts = [
      reviewVerdict("a", 1, { decision: "fail", score: 40, summary: "Wrong module." }),
    ];
    const outcome = decideReview(verdicts, 1, OPTIONS);
    expect(outcome.outcome).toBe("changes_requested");
    if (outcome.outcome !== "changes_requested") return;
    expect(outcome.issues).toHaveLength(1);
    expect(outcome.issues[0]?.description).toContain("Wrong module.");
  });

  it("keeps a failing reviewer's reason when another passes with only a nit", () => {
    const verdicts = [
      reviewVerdict("a", 1, {
        decision: "fail",
        score: 30,
        summary: "The feature is missing.",
        issues: [],
      }),
      reviewVerdict("b", 1, {
        decision: "pass",
        score: 92,
        issues: [{ severity: "nit", description: "Rename x." }],
      }),
    ];
    const outcome = decideReview(verdicts, 1, OPTIONS);
    expect(outcome.outcome).toBe("changes_requested");
    expect(JSON.stringify(outcome)).toContain("The feature is missing.");
    expect(JSON.stringify(outcome)).toContain("Rename x.");
  });

  it("names the score when the last round fails on the score alone", () => {
    const verdicts = [reviewVerdict("a", 3, { score: 70 })];
    const outcome = decideReview(verdicts, 3, OPTIONS);
    expect(outcome).toEqual({
      outcome: "escalated",
      reason:
        "Review did not pass after 3 of 3 rounds; the lowest score was 70 and a pass needs 80",
    });
  });

  it("passes with minor issues when the decision and score are good", () => {
    const verdicts = [
      reviewVerdict("a", 1, { issues: [{ severity: "nit", description: "Name." }] }),
    ];
    expect(decideReview(verdicts, 1, OPTIONS)).toEqual({ outcome: "passed" });
  });

  it("ignores verdicts from other rounds", () => {
    const verdicts = [
      reviewVerdict("a", 1, { decision: "fail", score: 10 }),
      reviewVerdict("a", 2, { score: 90 }),
    ];
    expect(decideReview(verdicts, 2, OPTIONS)).toEqual({ outcome: "passed" });
  });

  it("escalates at the last round and names the remaining blocker and major issues", () => {
    const verdicts = [
      reviewVerdict("a", 3, {
        decision: "fail",
        score: 20,
        issues: [
          { severity: "blocker", file: "a.ts", description: "Crash." },
          { severity: "major", file: "a.ts", description: "Slow." },
          { severity: "major", file: "b.ts", description: "Unsafe." },
          { severity: "nit", description: "Style." },
        ],
      }),
    ];
    const outcome = decideReview(verdicts, 3, OPTIONS);
    expect(outcome.outcome).toBe("escalated");
    if (outcome.outcome === "escalated") {
      expect(outcome.reason).toContain("1 blocker issue");
      expect(outcome.reason).toContain("2 major issues");
    }
  });

  it("requests changes instead of escalating before the last round", () => {
    const verdicts = [reviewVerdict("a", 2, { decision: "fail" })];
    expect(decideReview(verdicts, 2, OPTIONS).outcome).toBe("changes_requested");
  });
});

describe("a round decided before every reviewer answered", () => {
  const options = { passScore: 80, maxReviewRounds: 3 };
  const severities = ["blocker", "major", "minor", "nit"] as const;
  const kinds = [[], ...severities.map((s) => [s]), ["blocker", "nit"] as const];
  const every = (["pass", "fail"] as const).flatMap((decision) =>
    [0, 79, 80, 100].flatMap((score) =>
      kinds.map((found) =>
        reviewVerdict("a", 1, {
          decision,
          score,
          issues: found.map((severity) => ({ severity, description: severity })),
        }),
      ),
    ),
  );

  it("never turns a rejection into a pass, whatever the missing reviewer would have said", () => {
    let rejected = 0;
    for (const first of every) {
      if (decideReview([first], 1, options).outcome === "passed") continue;
      rejected += 1;
      for (const late of every) {
        expect(decideReview([first, late], 1, options).outcome).not.toBe("passed");
        expect(decideReview([late, first], 1, options).outcome).not.toBe("passed");
      }
    }
    expect(rejected).toBeGreaterThan(every.length / 2);
  });
});

describe("noChangeVerdict", () => {
  const made = {
    id: "v-none",
    taskId: "a",
    round: 1,
    threadId: "th-worker",
    at: "2026-12-26T00:00:00.000Z",
  };

  it("sends an implementation that changed nothing back, then hands it to the user", () => {
    const first = decideReview([noChangeVerdict(made)], 1, OPTIONS);
    expect(first.outcome).toBe("changes_requested");
    if (first.outcome === "changes_requested") {
      expect(first.issues).toEqual([
        expect.objectContaining({
          severity: "blocker",
          description: expect.stringContaining("no file changed"),
        }),
      ]);
    }
    const last = decideReview([noChangeVerdict({ ...made, round: 3 })], 3, OPTIONS);
    expect(last.outcome).toBe("escalated");
  });

  it("is told apart from a reviewer's own verdict", () => {
    expect(isNoChangeVerdict(noChangeVerdict(made))).toBe(true);
    expect(isNoChangeVerdict(reviewVerdict("a", 1))).toBe(false);
  });
});
