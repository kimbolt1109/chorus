import { CouncilSummarySchema } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aCouncil } from "@tests/support/councils.js";

import { cutQuestion, summarizeCouncil } from "./councilSummary.js";

describe("council summaries", () => {
  it("keeps what a list shows and drops the rest", () => {
    const summary = summarizeCouncil(aCouncil({ context: "a long context" }));
    expect(summary).toEqual({
      id: "council-1",
      question: "Should the cache survive a restart?",
      format: "council",
      status: "answering",
      seats: [
        { role: "voice", model: { profileId: "profile-a", model: "model-a" } },
        { role: "voice", model: { profileId: "profile-b", model: "model-b" } },
      ],
      createdAt: "2026-12-09T10:00:00.000Z",
    });
    expect(CouncilSummarySchema.parse(summary)).toEqual(summary);
  });

  it("cuts a question over 200 characters and marks the cut", () => {
    expect(cutQuestion("a".repeat(200))).toBe("a".repeat(200));
    expect(cutQuestion("a".repeat(201))).toBe(`${"a".repeat(199)}…`);
  });

  it("never cuts an emoji in half", () => {
    expect(cutQuestion("🙂".repeat(200))).toBe("🙂".repeat(200));
    expect(cutQuestion("🙂".repeat(300))).toBe(`${"🙂".repeat(199)}…`);
  });
});
