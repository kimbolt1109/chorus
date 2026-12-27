import type { ReviewVerdict } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamTask } from "@tests/support/entities.js";

import { givenUpForQuota } from "./quotaStops.js";

const verdictOf = (round: number) => ({ round }) as ReviewVerdict;

describe("a task given up for lack of quota", () => {
  it("keeps the round that only lacks a reviewer for the retry", () => {
    const verdicts = [verdictOf(1), verdictOf(2)];
    const task = aTeamTask({ status: "awaiting_review", reviewRound: 1, verdicts });
    expect(givenUpForQuota(task)).toEqual({ ...task, reviewRound: 2, reviewGap: true });
  });

  it("is left as it is when nobody has answered the next round, or it waits for something else", () => {
    const verdicts = [verdictOf(1)];
    const unanswered = aTeamTask({ status: "awaiting_review", reviewRound: 1, verdicts });
    expect(givenUpForQuota(unanswered)).toBe(unanswered);
    const rejected = aTeamTask({ status: "reviewed", reviewRound: 1, verdicts });
    expect(givenUpForQuota(rejected)).toBe(rejected);
  });
});
