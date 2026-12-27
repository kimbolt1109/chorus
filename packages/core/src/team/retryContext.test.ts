import { describe, expect, it } from "vitest";

import { briefAfterFailure, priorAttemptOf, reviewersStillNeeded } from "./retryContext.js";
import { modelRef, reviewVerdict, teamTask } from "./team.fixtures.js";

const OFF_BY_ONE = { severity: "major" as const, description: "The total is off by one" };
const TYPO = { severity: "nit" as const, description: "A typo in the name" };
const CHECK = { command: "pnpm test", passed: false, tail: "expected 2 received 3", round: 2 };

describe("priorAttemptOf", () => {
  it("takes the reason, the last reviewed round's issues and the last check", () => {
    const task = teamTask("a", "escalated", {
      escalation: "Still failing after 2 rounds",
      verdicts: [
        reviewVerdict("a", 1, { issues: [TYPO] }),
        reviewVerdict("a", 2, { issues: [OFF_BY_ONE] }),
      ],
      checks: [{ ...CHECK, round: 1, tail: "old" }, CHECK],
    });

    expect(priorAttemptOf(task)).toEqual({
      reason: "Still failing after 2 rounds",
      issues: [OFF_BY_ONE],
      check: CHECK,
    });
  });

  it("keeps what an earlier retry knew when the last attempt was never reviewed or checked", () => {
    const task = teamTask("a", "escalated", {
      escalation: "Worker failed: not signed in",
      priorAttempt: { reason: "first", issues: [OFF_BY_ONE], check: CHECK, branch: "b" },
    });

    expect(priorAttemptOf(task)).toEqual({
      reason: "Worker failed: not signed in",
      issues: [OFF_BY_ONE],
      check: CHECK,
    });
  });
});

describe("what a failed worker said last", () => {
  const said = { lastWords: "FINDING: the header is optional.", openTodos: ["the totals line"] };

  it("is kept for the retry, also when the retry fails before it says anything", () => {
    const task = teamTask("a", "escalated", { escalation: "Usage limit reached" });
    expect(priorAttemptOf(task, said)).toMatchObject(said);
    const again = { ...task, priorAttempt: priorAttemptOf(task, said) };
    expect(priorAttemptOf(again)).toMatchObject(said);
    expect(priorAttemptOf(again, { lastWords: "Newer" })).toMatchObject({ lastWords: "Newer" });
    expect(priorAttemptOf(again, { lastWords: "Newer" })).not.toHaveProperty("openTodos");
  });

  it("is quoted as unchecked", () => {
    const prior = { reason: "Usage limit reached", issues: [] };
    const brief = briefAfterFailure("Write a.txt", { ...prior, ...said }, true);
    expect(brief).toContain("last words, not checked:\nFINDING: the header is optional.");
    expect(brief).toContain("Its open to-dos:\n- the totals line");
    expect(briefAfterFailure("Write a.txt", prior, true)).not.toContain("last words");
  });

  it("adds at most 1,600 characters, and keeps the end", () => {
    const prior = { reason: "Usage limit reached", issues: [] };
    const without = briefAfterFailure("Write a.txt", prior, true).length;
    const lastWords = `${"word ".repeat(2_000)}LEFT: the totals line.`;
    const openTodos = Array.from({ length: 40 }, (_, at) => `Item ${at} of the list to do`);
    for (const left of [{ lastWords }, { openTodos }, { lastWords, openTodos }]) {
      const brief = briefAfterFailure("Write a.txt", { ...prior, ...left }, true);
      expect(brief.length - without).toBeLessThanOrEqual(1_600);
      if ("lastWords" in left) expect(brief).toContain("LEFT: the totals line.");
    }
  });
});

describe("briefAfterFailure", () => {
  const prior = { reason: "Review failed", issues: [OFF_BY_ONE], check: CHECK };

  it("adds nothing to a first attempt", () => {
    expect(briefAfterFailure("Write a.txt", undefined, false)).toBe("Write a.txt");
  });

  it("tells the next worker why, what to fix and what the check printed", () => {
    const brief = briefAfterFailure("Write a.txt", prior, true);

    expect(brief).toMatch(/^Write a\.txt\n\n/);
    expect(brief).toContain("Review failed");
    expect(brief).toContain("[major] - The total is off by one");
    expect(brief).toContain("`pnpm test` FAILED");
    expect(brief).toContain("expected 2 received 3");
    expect(brief).toContain("already in this folder");
  });

  it("claims only the committed work when some of it stayed in another folder", () => {
    const brief = briefAfterFailure("Write a.txt", { ...prior, uncommittedLeft: true }, true);

    expect(brief).not.toContain("already in this folder");
    expect(brief).toContain("Only what an earlier attempt committed");
  });

  it("does not claim the old work is there when the attempt starts over", () => {
    const brief = briefAfterFailure("Write a.txt", { reason: "x", issues: [] }, false);

    expect(brief).not.toContain("already in this folder");
    expect(brief).not.toContain("Reviewers reported");
  });
});

describe("reviewersStillNeeded", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ ref: modelRef(id, "m") }));
  const answered = teamTask("t", "awaiting_review", {
    verdicts: [reviewVerdict("t", 1, { reviewer: a!.ref })],
  });

  it("leaves out who already answered this round and fills only what is missing", () => {
    expect(reviewersStillNeeded(answered, 1, [a!, b!, c!], 2)).toEqual([b]);
  });

  it("asks everyone picked for a round nobody has answered", () => {
    expect(reviewersStillNeeded(answered, 2, [a!, b!], 2)).toEqual([a, b]);
  });
});
