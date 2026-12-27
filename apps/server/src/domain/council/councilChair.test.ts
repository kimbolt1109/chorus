import { describe, expect, it } from "vitest";

import type { CouncilTurnRequest } from "./councilPorts.js";
import { CouncilService } from "./councilService.js";

const block = (tag: string, value: unknown) =>
  `\`\`\`uriel-${tag}\n${JSON.stringify(value)}\n\`\`\``;

/** A council whose chair fails; `reply` may throw for a voice. The labels asked to stand in. */
async function standIns(
  format: "council" | "debate",
  labels: readonly string[],
  reply: (label: string, request: CouncilTurnRequest) => string,
) {
  const asked: string[] = [];
  const service = new CouncilService({
    turnRunner: {
      runTurn: (request) => {
        const label = request.seatId.slice(-1).toUpperCase();
        if (request.role === "chair") {
          if (request.seatId !== "seat-chair") asked.push(label);
          return Promise.reject(new Error("out of quota"));
        }
        const rawText = reply(label, request);
        return Promise.resolve({ rawText, inputTokens: 1, outputTokens: 1, threadId: null });
      },
    },
  });
  const { council } = await service.run({
    question: "Cache?",
    format,
    voices: labels.map((label) => ({ model: { profileId: label, model: "m" } })),
  });
  expect(council.status).toBe("failed");
  return asked;
}

const ANSWER = block("answer", { position: "Yes", confidence: "high" });

describe("the stand-in chair", () => {
  it("is not the voice whose own ballot was lost", async () => {
    const ballots: Record<string, string[]> = { B: ["C", "A"], C: ["A", "B"] };

    const asked = await standIns("council", ["A", "B", "C"], (label, { prompt }) => {
      if (!prompt.includes("anonymous peer cross-check")) return ANSWER;
      const ranking = ballots[label];
      if (ranking === undefined) throw new Error("out of quota");
      return block("critique", { ranking, changedPosition: false });
    });

    expect(asked).toEqual(["C", "A", "B"]);
  });

  it("can be any voice, one that dropped out of the last round included", async () => {
    const asked = await standIns("debate", ["A", "B"], (label, { prompt }) => {
      if (label === "A" && prompt.includes("Round 1 Debate Positions")) throw new Error("offline");
      return ANSWER;
    });

    expect(asked).toEqual(["B", "A"]);
  });
});
