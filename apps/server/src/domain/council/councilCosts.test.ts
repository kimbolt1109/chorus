import { reduceCouncil, type ModelRef } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CouncilTurnRequest, CouncilTurnRunner } from "@/domain/council/councilPorts.js";
import { CouncilService, InMemoryCouncilStore } from "@/domain/council/councilService.js";

const LABELS = ["A", "B", "C", "D", "E"];
/** 3,000 tokens at four characters each. */
const ANSWER_CHARS = 12_000;
const CHAIR: ModelRef = { profileId: "chair", model: "m" };

const fenced = (tag: string, value: unknown) => `\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``;

function answerOf(seatId: string, round: number): string {
  const block = fenced("uriel-answer", { position: "Yes", confidence: "high", keyPoints: [] });
  const mark = `round ${round} answer of ${seatId}`;
  const filler = "x".repeat((ANSWER_CHARS - block.length) / 2);
  return `${filler} ${mark} ${filler}\n${block}`;
}

const DECISION = fenced("uriel-decision", {
  recommendation: "Yes",
  agreement: "unanimous",
  confidence: "high",
});

/** Every turn costs 100 tokens in and 10 out. Voices resume their session when `resumes` says so. */
function setUp(resumes: boolean | undefined) {
  const calls: CouncilTurnRequest[] = [];
  const answered = new Map<string, number>();
  const turnRunner: CouncilTurnRunner = {
    ...(resumes === undefined ? {} : { canResume: () => resumes }),
    async runTurn(request) {
      calls.push(request);
      let rawText = DECISION;
      if (request.role === "voice" && request.prompt.includes("anonymous peer cross-check")) {
        const own = /You are Voice (\w)/.exec(request.prompt)?.[1];
        const seats = [...answered.keys()].map((seat) => seat.slice(-1).toUpperCase());
        rawText = fenced("uriel-critique", {
          ranking: seats.filter((label) => label !== own),
          changedPosition: false,
        });
      } else if (request.role === "voice") {
        const round = (answered.get(request.seatId) ?? 0) + 1;
        answered.set(request.seatId, round);
        rawText = answerOf(request.seatId, round);
      }
      return { rawText, inputTokens: 100, outputTokens: 10, threadId: `th-${request.seatId}` };
    },
  };
  const store = new InMemoryCouncilStore();
  const service = new CouncilService({ turnRunner, store });
  const voices = (count: number) =>
    LABELS.slice(0, count).map((label) => ({
      model: { profileId: `p-${label}`, model: "m" },
    }));
  return { service, store, calls, voices };
}

const crossChecks = (calls: readonly CouncilTurnRequest[]) =>
  calls.filter((call) => call.prompt.includes("anonymous peer cross-check"));

describe("cross-check size with five voices of 3,000 tokens", () => {
  it.each([
    ["resumed sessions", true],
    ["fresh sessions", false],
  ])("is at most 45%% of the answers in full, with %s", async (_what, resumes) => {
    const { service, calls, voices } = setUp(resumes);

    const { council } = await service.run({ question: "Q?", voices: voices(5), chair: CHAIR });

    const total = crossChecks(calls).reduce((sum, call) => sum + call.prompt.length, 0);
    expect(crossChecks(calls)).toHaveLength(5);
    expect(council.critiques).toHaveLength(5);
    // Before: each of five prompts held all five answers in full.
    expect(total).toBeLessThanOrEqual(0.45 * 5 * 5 * ANSWER_CHARS);
  });
});

describe("a voice's own answer", () => {
  it("is left out of the cross-check when its session is resumed", async () => {
    const { service, calls, voices } = setUp(true);

    await service.run({ question: "Q?", voices: voices(2), chair: CHAIR });

    for (const call of crossChecks(calls)) {
      expect(call.threadId).toBe(`th-${call.seatId}`);
      expect(call.prompt).not.toContain(`answer of ${call.seatId}`);
      expect(call.prompt).toContain("earlier in this conversation");
    }
  });

  it.each([
    ["the provider cannot resume", false],
    ["the runner does not say", undefined],
  ])("is quoted in the cross-check when %s", async (_what, resumes) => {
    const { service, calls, voices } = setUp(resumes);

    await service.run({ question: "Q?", voices: voices(2), chair: CHAIR });

    for (const call of crossChecks(calls)) {
      expect(call.prompt).not.toContain("earlier in this conversation");
      expect(call.prompt).toContain("### Answer ");
      expect(call.prompt).toMatch(/## Your Own Answer \(Voice \w[^\n]*\nx{100}/);
    }
  });

  it.each([
    ["left out of", true],
    ["quoted in", false],
  ])("is %s the second debate round, by whether it resumes", async (_what, resumes) => {
    const { service, calls, voices } = setUp(resumes);

    await service.run({ question: "Q?", format: "debate", voices: voices(2), chair: CHAIR });

    const rebuttals = calls.filter((call) => call.prompt.includes("Round 1 Debate Positions"));
    expect(rebuttals).toHaveLength(2);
    for (const call of rebuttals) {
      const own = `round 1 answer of ${call.seatId}`;
      expect(call.prompt.includes(own)).toBe(!resumes);
      expect(call.prompt.includes("already in this conversation")).toBe(resumes);
      expect(call.prompt).toMatch(/round 1 answer of seat-voice-/);
    }
  });
});

describe("council token usage", () => {
  it("is stored on the council and grows with a follow-up", async () => {
    const { service, store, voices } = setUp(true);

    const first = await service.run({ question: "Q?", voices: voices(2), chair: CHAIR });

    expect(first.council.usage).toEqual({ inputTokens: 500, outputTokens: 50 });
    expect(first.usage).toEqual({ inputTokens: 500, outputTokens: 50, totalTokens: 550 });
    expect(reduceCouncil(store.listEvents(first.council.id))?.usage).toEqual(first.council.usage);

    const next = await service.followUp(first.council.id, "And then?");

    expect(next.usage).toEqual({ inputTokens: 1000, outputTokens: 100 });
  });
});
