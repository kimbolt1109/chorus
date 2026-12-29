import { describe, expect, it } from "vitest";

import {
  parseCouncilAnswerBlock,
  parseCouncilCritiqueBlock,
  parseCouncilDecisionBlock,
  parseCouncilPlanBlock,
  parseCouncilVerificationBlock,
} from "./councilBlocks.js";
import type { Council, CouncilEvent } from "./councilModel.js";
import {
  buildChairDecisionPrompt,
  buildCrossCheckPrompt,
  buildFuguDecomposePrompt,
  buildVerifierPrompt,
} from "./councilPrompts.js";
import { extractGatewayPrompt, resolveGatewayModel } from "./openaiContract.js";
import { reduceCouncil } from "./reduceCouncil.js";
import { rankCouncilVoices } from "./voiceRanking.js";

describe("council block parsers", () => {
  it("parses uriel-plan and legacy chorus-answer blocks cleanly", () => {
    const plan = parseCouncilPlanBlock(
      'Thinking...\n```uriel-plan\n{"summary":"Split into 2 parts","subproblems":["A","B"],"acceptanceChecks":["tests pass"],"suggestedLenses":["security","speed"]}\n```',
    );
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.data.subproblems).toEqual(["A", "B"]);

    const answer = parseCouncilAnswerBlock(
      'My view.\n```chorus-answer\n{"position":"Use WAL","confidence":"high","keyPoints":["faster reads"]}\n```',
    );
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.data.position).toBe("Use WAL");
  });

  it("rejects critiques that rank their own label or an unknown label", () => {
    const selfRanked = parseCouncilCritiqueBlock(
      '```uriel-critique\n{"ranking":["A","B"],"notes":[],"changedPosition":false,"revisedPosition":null}\n```',
      "A",
      ["A", "B", "C"],
    );
    expect(selfRanked.ok).toBe(false);

    const valid = parseCouncilCritiqueBlock(
      '```uriel-critique\n{"ranking":["C","B"],"notes":[{"label":"C","strongest":"clear","problems":[]}],"changedPosition":false,"revisedPosition":null}\n```',
      "A",
      ["A", "B", "C"],
    );
    expect(valid.ok).toBe(true);
  });

  it("rejects a verification block that marks passed: true while a check is unmet", () => {
    const expected = { labels: ["A", "B"], acceptanceChecks: ["build"] };
    const bad = parseCouncilVerificationBlock(
      '```uriel-verification\n{"passed":true,"winningLabel":"A","score":90,"checks":[{"check":"build","met":false,"evidence":"failed"}],"requiredFixes":[]}\n```',
      expected,
    );
    expect(bad.ok).toBe(false);

    const good = parseCouncilVerificationBlock(
      '```uriel-verification\n{"passed":false,"winningLabel":"B","score":65,"checks":[{"check":"build","met":false,"evidence":"ts error"}],"requiredFixes":["fix type"]}\n```',
      expected,
    );
    expect(good.ok).toBe(true);
  });

  it("keeps a block whole when a string inside it holds a code fence", () => {
    const answer = parseCouncilAnswerBlock(
      '```uriel-answer\n{"position":"Wrap it in ``` fences","confidence":"high","keyPoints":[]}\n```\nThat is all.',
    );
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.data.position).toBe("Wrap it in ``` fences");
  });

  it.each([
    ["at the end of the reply", ""],
    ["before another code block", "\n```sh\nls\n```"],
  ])("accepts a block closed on its JSON line %s", (_where, after) => {
    const answer = parseCouncilAnswerBlock(
      `\`\`\`uriel-answer\n{"position":"Yes","confidence":"high","keyPoints":[]}\`\`\`${after}`,
    );
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.data.position).toBe("Yes");
  });

  it("parses uriel-decision blocks", () => {
    const decision = parseCouncilDecisionBlock(
      'Summary.\n```uriel-decision\n{"recommendation":"Ship WAL","reasons":["concurrency"],"agreement":"majority","dissent":[{"label":"C","point":"backup safety"}],"confidence":"medium","openQuestions":[],"nextSteps":["update backup script"]}\n```',
    );
    expect(decision.ok).toBe(true);
    if (decision.ok) expect(decision.data.agreement).toBe("majority");
  });
});

describe("council anonymity & prompts", () => {
  it("never leaks provider or model names in cross-check prompts", () => {
    const prompt = buildCrossCheckPrompt({
      question: "Should we use SQLite WAL mode?",
      ownLabel: "A",
      ownAnswer: "Yes with checkpointing.",
      otherAnswers: [
        { label: "A", rawText: "Yes with checkpointing.", position: "Yes" },
        { label: "B", rawText: "No, backups break.", position: "No" },
        { label: "C", rawText: "Yes with online backup API.", position: "Yes" },
      ],
    });
    expect(prompt).toContain("Answer B");
    expect(prompt).toContain("Answer C");
    expect(prompt).not.toContain("### Answer A");
    expect(prompt.toLowerCase()).not.toContain("claude");
    expect(prompt.toLowerCase()).not.toContain("codex");
    expect(prompt.toLowerCase()).not.toContain("gemini");
    expect(prompt.toLowerCase()).not.toContain("opencode");
  });

  it("gives the judges the request's context and every changed position", () => {
    const context = "The database lives on a network share.";
    const block = { position: "Yes", confidence: "high" as const, keyPoints: [] };
    const answers = [{ label: "A", rawText: "Enable WAL.", block }];
    const critiques = [
      {
        label: "B",
        block: {
          ranking: ["A"],
          notes: [],
          changedPosition: true,
          revisedPosition: "Keep the rollback journal",
        },
      },
    ];
    const question = "Should we use SQLite WAL mode?";
    const cross = buildCrossCheckPrompt({
      question,
      context,
      ownLabel: "B",
      ownAnswer: "No.",
      otherAnswers: [{ label: "A", rawText: "Enable WAL.", position: "Yes" }],
    });
    const verifier = buildVerifierPrompt({ question, context, plan: null, answers, critiques });
    const chair = buildChairDecisionPrompt({
      question,
      context,
      format: "council",
      plan: null,
      answers,
      critiques,
      verifications: [],
    });
    for (const prompt of [cross, verifier, chair]) expect(prompt).toContain(context);
    for (const prompt of [verifier, chair]) expect(prompt).toContain("Keep the rollback journal");
  });

  it("includes voice count and uriel-plan tag in Fugu decompose prompt", () => {
    const prompt = buildFuguDecomposePrompt({
      question: "Design a lock-free queue",
      context: "Rust 1.95",
      voiceCount: 3,
    });
    expect(prompt).toContain("up to 3 distinct lenses");
    expect(prompt).toContain("```uriel-plan");
  });
});

describe("reduceCouncil & Borda ranking", () => {
  it("folds a full Fugu lifecycle and ranks voices from anonymous critiques", () => {
    const initial: Council = {
      id: "c-1",
      projectId: "p-1",
      groupId: "balanced",
      question: "Best caching layer?",
      context: null,
      format: "fugu",
      status: "decomposing",
      round: 1,
      maxVerificationRounds: 2,
      seats: [
        {
          seatId: "s-a",
          label: "A",
          role: "voice",
          model: { profileId: "claude", model: "opus" },
          lens: null,
          threadId: null,
          status: "pending",
          absentReason: null,
        },
        {
          seatId: "s-b",
          label: "B",
          role: "voice",
          model: { profileId: "codex", model: "sol" },
          lens: null,
          threadId: null,
          status: "pending",
          absentReason: null,
        },
      ],
      plan: null,
      answers: [],
      critiques: [],
      verifications: [],
      decision: null,
      error: null,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    };

    const events: CouncilEvent[] = [
      { type: "council.created", council: initial },
      {
        type: "council.answer.recorded",
        answer: {
          seatId: "s-a",
          label: "A",
          round: 1,
          rawText: "Use LRU",
          block: { position: "LRU", confidence: "high", keyPoints: ["simple"] },
          at: "2026-12-09T00:01:00.000Z",
        },
      },
      {
        type: "council.answer.recorded",
        answer: {
          seatId: "s-b",
          label: "B",
          round: 1,
          rawText: "Use SQLite",
          block: { position: "SQLite", confidence: "medium", keyPoints: ["durable"] },
          at: "2026-12-09T00:01:05.000Z",
        },
      },
      {
        type: "council.critique.recorded",
        critique: {
          seatId: "s-a",
          label: "A",
          round: 1,
          rawText: "B is solid",
          block: { ranking: ["B"], notes: [], changedPosition: false, revisedPosition: null },
          at: "2026-12-09T00:02:00.000Z",
        },
      },
      {
        type: "council.decision.recorded",
        decision: {
          seatId: "s-chair",
          round: 1,
          rawText: "Use SQLite",
          block: {
            recommendation: "Use SQLite",
            reasons: ["survives restart"],
            agreement: "majority",
            dissent: [],
            confidence: "high",
            openQuestions: [],
            nextSteps: [],
          },
          fallbackChair: false,
          at: "2026-12-09T00:03:00.000Z",
        },
      },
    ];

    const reduced = reduceCouncil(events);
    expect(reduced?.status).toBe("decided");
    expect(reduced?.decision?.block.recommendation).toBe("Use SQLite");
    expect(rankCouncilVoices(reduced!)).toEqual(["B", "A"]);
  });
});

describe("OpenAI gateway contract", () => {
  it("routes uriel model ids to formats and optional groups", () => {
    expect(resolveGatewayModel("uriel/fugu")).toEqual({ format: "fugu", groupId: null });
    expect(resolveGatewayModel("uriel/council")).toEqual({ format: "council", groupId: null });
    expect(resolveGatewayModel("uriel/quick-poll")).toEqual({
      format: "quick_poll",
      groupId: null,
    });
    expect(resolveGatewayModel("uriel/debate")).toEqual({ format: "debate", groupId: null });
    expect(resolveGatewayModel("uriel/group/thorough")).toEqual({
      format: "fugu",
      groupId: "thorough",
    });
  });

  it("extracts the final user turn as question and earlier turns as context", () => {
    const extracted = extractGatewayPrompt([
      { role: "system", content: "Be concise." },
      { role: "user", content: "First question" },
      { role: "assistant", content: "First reply" },
      { role: "user", content: "Final question" },
    ]);
    expect(extracted.question).toBe("Final question");
    expect(extracted.context).toContain("[system]\nBe concise.");
    expect(extracted.context).toContain("[assistant]\nFirst reply");
  });
});
