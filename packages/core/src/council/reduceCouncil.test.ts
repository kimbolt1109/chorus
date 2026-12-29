import { describe, expect, it } from "vitest";

import { CouncilSchema, type Council } from "./councilModel.js";
import { applyCouncilEvent } from "./reduceCouncil.js";

const at = "2026-12-27T10:00:00.000Z";

function aCouncil(overrides: Partial<Council> = {}): Council {
  return {
    ...CouncilSchema.parse({
      id: "council-1",
      projectId: null,
      question: "Which store?",
      format: "council",
      status: "answering",
      seats: [],
      createdAt: at,
      updatedAt: at,
    }),
    ...overrides,
  };
}

describe("a follow-up", () => {
  it("clears the error of the round before it", () => {
    const failed = aCouncil({ status: "failed", error: "Council requires at least 2 voices" });

    const next = applyCouncilEvent(failed, {
      type: "council.followup.started",
      question: "And for backups?",
      round: 2,
      at,
    });

    expect(next).toMatchObject({ status: "answering", round: 2, error: null });
  });
});
