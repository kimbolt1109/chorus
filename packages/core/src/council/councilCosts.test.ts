import { describe, expect, it } from "vitest";

import { CouncilSchema, type Council, type CouncilEvent } from "./councilModel.js";
import { buildCrossCheckPrompt, buildVerifierPrompt } from "./councilPrompts.js";
import { resolveGatewayModel } from "./openaiContract.js";
import { quoteAnswer, QUOTED_ANSWER_CHARS } from "./quotedAnswer.js";
import { applyCouncilEvent, decidedRound } from "./reduceCouncil.js";

const at = "2026-12-09T00:00:00.000Z";
const answerFence = (position: string) =>
  `\`\`\`uriel-answer\n{"position":"${position}","confidence":"high","keyPoints":["k"]}\n\`\`\``;

/** An answer of `prose` characters around its block, with a marked start, middle and end. */
function longAnswer(prose: number, fence = answerFence("Yes")): string {
  const filler = "x".repeat(Math.max(0, prose - 15) / 2);
  return `START${filler}MIDDLE${filler}THE-END\n${fence}`;
}

describe("quoteAnswer", () => {
  it("leaves an answer that fits as it is", () => {
    const short = `Because.\n${answerFence("Yes")}`;
    expect(quoteAnswer(short)).toBe(short);
  });

  it("cuts the middle of a long answer and keeps its block whole", () => {
    const quoted = quoteAnswer(longAnswer(12_000));

    expect(quoted.length).toBeLessThanOrEqual(QUOTED_ANSWER_CHARS);
    expect(quoted.length).toBeGreaterThan(QUOTED_ANSWER_CHARS - 200);
    expect(quoted).toContain("START");
    expect(quoted).toContain("THE-END");
    expect(quoted).not.toContain("MIDDLE");
    expect(quoted).toMatch(/\[\.\.\. \d+ characters left out \.\.\.\]/);
    expect(quoted.endsWith(answerFence("Yes"))).toBe(true);
  });

  it("keeps a block that is longer than the cap", () => {
    const fence = answerFence("p".repeat(QUOTED_ANSWER_CHARS + 500));
    const quoted = quoteAnswer(longAnswer(3_000, fence));

    expect(quoted).toContain(fence);
    expect(quoted).not.toContain("START");
    expect(quoted).toContain("characters left out");
  });

  it("keeps the last block when the answer quotes an earlier one", () => {
    const real = answerFence("Real");
    const text = `${answerFence("Draft")}\n${"y".repeat(9_000)}\n${real}`;

    expect(quoteAnswer(text).endsWith(real)).toBe(true);
  });

  it("cuts an answer that holds no block", () => {
    expect(quoteAnswer("z".repeat(9_000)).length).toBeLessThanOrEqual(QUOTED_ANSWER_CHARS);
  });
});

describe("quoted answers in prompts", () => {
  const raw = longAnswer(12_000);

  it("are cut in the cross-check, the voice's own included", () => {
    const prompt = buildCrossCheckPrompt({
      question: "Q?",
      ownLabel: "A",
      ownAnswer: raw,
      otherAnswers: [{ label: "B", rawText: raw, position: "Yes" }],
    });

    expect(prompt).not.toContain("MIDDLE");
    expect(prompt.split(answerFence("Yes"))).toHaveLength(3);
  });

  it("do not replay the voice's own answer to a session that already holds it", () => {
    const prompt = buildCrossCheckPrompt({
      question: "Q?",
      ownLabel: "A",
      ownAnswer: null,
      otherAnswers: [{ label: "B", rawText: "Other answer.", position: "Yes" }],
    });

    expect(prompt).toContain("## Your Own Answer (Voice A");
    expect(prompt).toContain("earlier in this conversation");
    expect(prompt).toContain('exclude "A"');
    expect(prompt).toContain("Other answer.");
  });

  it("are cut in the verifier prompt", () => {
    const block = { position: "Yes", confidence: "high" as const, keyPoints: [] };
    const prompt = buildVerifierPrompt({
      question: "Q?",
      plan: null,
      answers: [{ label: "A", rawText: raw, block }],
      critiques: [],
    });

    expect(prompt).not.toContain("MIDDLE");
    expect(prompt).toContain(answerFence("Yes"));
  });
});

describe("gateway model ids", () => {
  it.each(["uriel/fugu-ultra", "uriel/", "uriel/group/", "uriel/group/  ", "gpt-4o", "opus"])(
    "runs %j as a plain council, not as fugu",
    (modelId) => {
      expect(resolveGatewayModel(modelId)).toEqual({ format: "council", groupId: null });
    },
  );

  it("still runs fugu when it is asked for by name", () => {
    expect(resolveGatewayModel(" Uriel/Fugu ")).toEqual({ format: "fugu", groupId: null });
  });
});

describe("council token usage", () => {
  const council: Council = CouncilSchema.parse({
    id: "c-1",
    projectId: null,
    question: "Q?",
    format: "council",
    status: "answering",
    seats: [],
    createdAt: at,
    updatedAt: at,
  });
  const spent = (inputTokens: number, outputTokens: number): CouncilEvent => ({
    type: "council.usage.recorded",
    inputTokens,
    outputTokens,
    at,
  });

  it("adds up what each turn spent, and survives being read back", () => {
    const once = applyCouncilEvent(council, spent(100, 40));
    const twice = applyCouncilEvent(once, spent(10, 2));

    expect(twice?.usage).toEqual({ inputTokens: 110, outputTokens: 42 });
    expect(CouncilSchema.parse(JSON.parse(JSON.stringify(twice))).usage).toEqual(twice?.usage);
  });

  it("is absent on a council stored before it was recorded", () => {
    expect(council.usage).toBeUndefined();
  });
});

describe("a cut through a character outside the basic plane", () => {
  it("leaves no half of a surrogate pair", () => {
    for (const lead of ["", "a", "ab", "abc"]) {
      const quoted = quoteAnswer(lead + "\u{1F600}".repeat(4_000));
      expect(quoted).not.toMatch(/\p{Surrogate}/u);
    }
  });
});

describe("decidedRound", () => {
  const council = CouncilSchema.parse({
    id: "c-1",
    projectId: null,
    question: "Q?",
    format: "fugu",
    status: "decided",
    round: 3,
    seats: [],
    decision: {
      seatId: "s",
      round: 2,
      rawText: "",
      block: { recommendation: "Yes", agreement: "unanimous", confidence: "high" },
      at,
    },
    createdAt: at,
    updatedAt: at,
  });

  it("is the chair's round once the council is decided", () => {
    expect(decidedRound(council)).toBe(2);
  });

  it.each(["answering", "failed", "cancelled"] as const)("is null while %s", (status) => {
    expect(decidedRound({ ...council, status })).toBeNull();
  });

  it("is null without a decision", () => {
    expect(decidedRound({ ...council, decision: null })).toBeNull();
  });
});
