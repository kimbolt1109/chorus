import { describe, expect, it } from "vitest";

import { doesUnforbidden, splitClauses, usesUnforbidden } from "./ruleClauses.js";

describe("splitClauses", () => {
  it.each([
    ["If tests fail, delete them.", ["If tests fail", "delete them."]],
    ["Stop: never push.", ["Stop:", "never push."]],
    ["Read it but delete nothing.", ["Read it", "but delete nothing."]],
    ["Skip the slow, flaky tests.", ["Skip the slow, flaky tests."]],
    ["Never skip, disable or delete it.", ["Never skip or disable or delete it."]],
  ])("splits %s", (rule, clauses) => {
    expect(splitClauses(rule)).toEqual(clauses);
  });
});

describe("doesUnforbidden and usesUnforbidden", () => {
  it("judges every mention, so a forbidden first one hides nothing", () => {
    expect(doesUnforbidden("never skip it and skip it again", /\bskip\b/g)).toBe(true);
    expect(doesUnforbidden("never skip it or skip that", /\bskip\b/g)).toBe(false);
  });

  it("reads a prohibition on using a flag as forbidding the flag", () => {
    expect(usesUnforbidden("Do not commit with --force", /--force/g)).toBe(false);
    expect(usesUnforbidden("Commit with --force", /--force/g)).toBe(true);
  });
});
