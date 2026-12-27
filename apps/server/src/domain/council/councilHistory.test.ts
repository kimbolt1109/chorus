import type { CouncilDecisionRecord, CouncilEvent } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aCouncil } from "@tests/support/councils.js";

import { askedQuestions, buildPreviousDecisionSummary } from "./councilHistory.js";

const at = "2026-12-27T10:00:00.000Z";

function decisionOf(recommendation: string): CouncilDecisionRecord {
  return {
    seatId: "seat-chair",
    round: 1,
    rawText: "",
    block: {
      recommendation,
      reasons: [`because of ${recommendation}`],
      agreement: "split",
      dissent: [{ label: "B", point: "too slow" }],
      confidence: "low",
      openQuestions: ["how large?"],
      nextSteps: [],
    },
    fallbackChair: false,
    at,
  };
}

const asked = (question: string): CouncilEvent => ({
  type: "council.followup.started",
  question,
  round: 2,
  at,
});
const decided = (recommendation: string): CouncilEvent => ({
  type: "council.decision.recorded",
  decision: decisionOf(recommendation),
});

describe("askedQuestions", () => {
  it("pairs each question with the decision made on it", () => {
    const events: CouncilEvent[] = [
      { type: "council.created", council: aCouncil({ question: "One?" }) },
      decided("first"),
      asked("Two?"),
      { type: "council.status", status: "failed", at },
      asked("Three?"),
      decided("third"),
    ];

    expect(
      askedQuestions(events).map((entry) => [
        entry.question,
        entry.decision?.block.recommendation ?? null,
      ]),
    ).toEqual([
      ["One?", "first"],
      ["Two?", null],
      ["Three?", "third"],
    ]);
  });
});

describe("buildPreviousDecisionSummary", () => {
  it("is null until something was decided", () => {
    expect(buildPreviousDecisionSummary([])).toBeNull();
    expect(buildPreviousDecisionSummary([{ question: "One?", decision: null }])).toBeNull();
  });

  it("gives the newest decision in full and the older ones as one line", () => {
    const summary = buildPreviousDecisionSummary([
      { question: "One?", decision: decisionOf("use\n  a queue") },
      { question: "Two?", decision: decisionOf("use a log") },
      { question: "Three?", decision: null },
    ]);

    expect(summary).toBe(
      [
        "Earlier question: One?",
        "Recommendation: use a queue",
        "Earlier question: Two?",
        "Recommendation: use a log (agreement: split, confidence: low)",
        "Reasons: because of use a log",
        "Dissent: Voice B: too slow",
        "Open questions: how large?",
        "Earlier question: Three?",
        "Not answered: the council stopped before it decided.",
      ].join("\n"),
    );
  });

  it("cuts long text only in the middle of a long conversation", () => {
    const long = (mark: string) => mark + "x".repeat(1_000);
    const summary = buildPreviousDecisionSummary(
      ["a", "b", "c"].map((mark) => ({ question: long(mark), decision: decisionOf(long(mark)) })),
    );

    const lines = summary?.split("\n") ?? [];
    expect(lines.slice(0, 5).map((line) => line.length)).toEqual([
      "Earlier question: ".length + 1_001,
      "Recommendation: ".length + 200,
      "Earlier question: ".length + 200,
      "Recommendation: ".length + 200,
      "Earlier question: ".length + 1_001,
    ]);
  });
});
