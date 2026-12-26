import { describe, expect, it } from "vitest";

import { parseCouncilCritiqueBlock, parseCouncilVerificationBlock } from "./councilBlocks.js";
import { critiqueExample, verificationExample } from "./councilExamples.js";
import { CouncilSchema } from "./councilModel.js";
import { buildCrossCheckPrompt, buildVerifierPrompt } from "./councilPrompts.js";
import { bestScoredRound } from "./reduceCouncil.js";

const fenced = (tag: string, value: unknown) => `\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``;

/** Every list over `alphabet` that is at most `length` long. */
function lists(alphabet: readonly string[], length: number): string[][] {
  if (length === 0) return [[]];
  const shorter = lists(alphabet, length - 1);
  const longest = shorter.filter((list) => list.length === length - 1);
  return [...shorter, ...longest.flatMap((list) => alphabet.map((item) => [...list, item]))];
}

describe("a ballot", () => {
  it.each([2, 3, 4])("of %i voices passes only as a permutation of the other labels", (voices) => {
    const labels = ["A", "B", "C", "D"].slice(0, voices);
    for (const own of labels) {
      const others = labels.filter((label) => label !== own);
      for (const ranking of lists([...labels, "Z"], voices)) {
        const block = { ranking, notes: [], changedPosition: false, revisedPosition: null };
        const result = parseCouncilCritiqueBlock(fenced("uriel-critique", block), own, labels);
        const isPermutation = [...ranking].sort().join() === others.join();
        expect(result.ok, `${own} ranked [${ranking.join()}]`).toBe(isPermutation);
      }
    }
  });
});

describe("a passing verdict", () => {
  const expected = { labels: ["A", "B"], acceptanceChecks: ["Survives restart", "Bounded"] };
  const check = (name: string) => ({ check: name, met: true, evidence: "seen" });
  const pass = {
    passed: true,
    winningLabel: "B",
    score: 90,
    checks: [check("Survives restart"), check("Bounded")],
    requiredFixes: [],
  };
  const verdict = (changes: object, against = expected) =>
    parseCouncilVerificationBlock(fenced("uriel-verification", { ...pass, ...changes }), against);

  it("is accepted with a check per item, a known winner and nothing left to fix", () => {
    expect(verdict({}).ok).toBe(true);
  });

  it("is refused in the vacuous shape the audit probed", () => {
    const probe = { winningLabel: "Z", score: 100, checks: [], requiredFixes: ["still broken"] };
    expect(verdict(probe).ok).toBe(false);
    expect(verdict(probe, { labels: ["A", "B"], acceptanceChecks: [] }).ok).toBe(false);
  });

  it.each([
    ["an unknown winner", { winningLabel: "Z" }, "winningLabel"],
    ["no winner", { winningLabel: null }, "winningLabel"],
    ["a fix still required", { requiredFixes: ["bound the cache"] }, "requiredFixes"],
    ["an item left unchecked", { checks: [check("Bounded")] }, "2 acceptance checks"],
    ["one check twice", { checks: [check("Bounded"), check("bounded ")] }, "2 acceptance checks"],
  ])("is refused with %s", (_what, changes, reason) => {
    const result = verdict(changes);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(reason);
  });

  it("needs one check even when the plan wrote none", () => {
    const none = { labels: ["A", "B"], acceptanceChecks: [] };
    expect(verdict({ checks: [] }, none).ok).toBe(false);
    expect(verdict({ checks: [check("Answers the request")] }, none).ok).toBe(true);
  });

  it("hands back the block of a pass it refuses, so the verdict is not lost", () => {
    expect(verdict({ requiredFixes: ["bound the cache"] })).toMatchObject({
      ok: false,
      refused: { passed: true, score: 90, requiredFixes: ["bound the cache"] },
    });
  });

  it("hands back no block for a reply that held none", () => {
    const result = parseCouncilVerificationBlock("It passes.", expected);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("refused");
  });

  const unmet = { check: "Bounded", met: false, evidence: "grows" };
  const held = { requiredFixes: ["bound the cache"], unmetChecks: ["Bounded"] };
  const against = {
    checks: [check("Survives restart"), unmet],
    requiredFixes: ["bound the cache"],
  };
  const block = JSON.stringify({ ...pass, ...against });

  it.each([
    ["refuses", fenced("uriel-verification", { ...pass, ...against })],
    ["cannot shape", fenced("uriel-verification", { ...pass, ...against, score: 92.5 })],
    ["cannot parse", `\`\`\`uriel-verification\n${block.slice(0, -1)},}\n\`\`\``],
    ["finds under another tag", fenced("json", { ...pass, ...against })],
  ])("says what a reply it %s held against a pass", (_what, reply) => {
    expect(parseCouncilVerificationBlock(reply, expected)).toMatchObject({
      ok: false,
      objections: held,
    });
  });

  it("counts an unmet check it cannot name", () => {
    const reply = `{"checks":[{"check":"Keeps {}","met":false,"evidence":"no"}],}`;
    expect(parseCouncilVerificationBlock(reply, expected)).toMatchObject({
      objections: { requiredFixes: [], unmetChecks: [""] },
    });
  });

  it("holds nothing against a pass when an unreadable reply named nothing", () => {
    const slip = fenced("uriel-verification", { ...pass, score: 92.5 });
    expect(parseCouncilVerificationBlock(slip, expected)).not.toHaveProperty("objections");
    const template = verificationExample(["A"]);
    expect(parseCouncilVerificationBlock(template, expected)).not.toHaveProperty("objections");
  });

  it("asks nothing of a failing verdict", () => {
    const failed = { passed: false, winningLabel: null, checks: [], requiredFixes: ["x"] };
    expect(verdict(failed).ok).toBe(true);
  });
});

describe("format examples", () => {
  it("rank exactly the labels the reader was shown, in the order shown", () => {
    const prompt = buildCrossCheckPrompt({
      question: "Enable WAL?",
      ownLabel: "B",
      ownAnswer: "No.",
      otherAnswers: [
        { label: "C", rawText: "Maybe.", position: "Maybe" },
        { label: "A", rawText: "Yes.", position: "Yes" },
      ],
    });
    expect(prompt).toContain('"ranking":["C","A"]');
    expect(prompt).toContain(critiqueExample(["C", "A"]));
    expect(prompt).not.toContain('"B"],"notes"');
  });

  it("do not suggest a verdict, a score or a winner", () => {
    const block = { position: "Yes", confidence: "high" as const, keyPoints: [] };
    const prompt = buildVerifierPrompt({
      question: "Enable WAL?",
      plan: null,
      answers: [{ label: "A", rawText: "Yes.", block }],
      critiques: [],
    });
    expect(prompt).toContain(verificationExample(["A"]));
    expect(prompt).not.toMatch(/"passed":true|"score":\d|"winningLabel":"A"/);
    expect(prompt).toContain("No acceptance checks were written");
    expect(prompt).toContain("as your checks, at least one");
  });
});

describe("bestScoredRound", () => {
  const record = (round: number, score: number, passed = false) => ({
    round,
    block: { score, passed },
  });

  it.each([
    ["the higher score", [record(1, 80), record(2, 40)], 1, 1],
    ["the later round on a tie", [record(1, 60), record(2, 60)], 1, 2],
    ["a pass over a higher failing score", [record(1, 95), record(2, 70, true)], 1, 2],
    ["only rounds of this question", [record(1, 99), record(2, 10)], 2, 2],
    ["nothing when no round was scored", [], 1, null],
  ])("picks %s", (_what, verifications, fromRound, best) => {
    expect(bestScoredRound(verifications, fromRound)).toBe(best);
  });
});

describe("a stored council", () => {
  it("still loads with a ballot and a verdict the new rules would refuse", () => {
    const at = "2026-12-09T00:00:00.000Z";
    const stored = {
      id: "c-1",
      projectId: null,
      question: "Old",
      format: "fugu",
      status: "decided",
      seats: [],
      critiques: [
        {
          seatId: "s-a",
          label: "A",
          round: 1,
          rawText: "",
          block: { ranking: ["B", "B", "B"], changedPosition: false },
          at,
        },
      ],
      verifications: [
        {
          seatId: "s-v",
          round: 1,
          rawText: "",
          block: { passed: true, winningLabel: "Z", score: 100, requiredFixes: ["x"] },
          at,
        },
      ],
      createdAt: at,
      updatedAt: at,
    };
    expect(CouncilSchema.safeParse(stored).success).toBe(true);
  });
});
