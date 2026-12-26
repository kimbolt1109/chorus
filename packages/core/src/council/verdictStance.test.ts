import { describe, expect, it } from "vitest";

import { parseCouncilVerificationBlock } from "./councilBlocks.js";
import { verificationExample } from "./councilExamples.js";
import { readVerdictStance } from "./verdictStance.js";

const TAGS = ["uriel-verification"];
const block = (body: string) => `\`\`\`uriel-verification\n${body}\n\`\`\``;

describe("readVerdictStance", () => {
  it.each([
    ["a passed field of false", block('{ "passed": false, "score": 20, "checks": [ }')],
    ["a passed field of false as text", block('{"passed":"false","score":"twenty"}')],
    ["the field in a sentence", "My verdict is passed: false, because nothing survives a restart."],
    ["the round fails", "Neither answer survives a restart. This round FAILS and must be redone."],
    ["the round failed", "Round 1 failed."],
    ["a verdict line", "Checked everything.\n**Verdict: FAIL**"],
    ["the round does not pass", "The round does not pass yet."],
    ["I fail this round", "Nothing is bounded, so I fail this round."],
    ["I cannot pass this round", "I cannot pass this round."],
    ["no answer passes", "No answer meets every check."],
    ["neither answer passes", "Neither answer passes."],
  ])("is a failure for %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS)).toBe("fail");
  });

  it.each([
    ["a score with a decimal", block('{"passed":true,"winningLabel":"A","score":92.5}')],
    ["a stray comma", `Both checks hold.\n${block('{"passed":true,"score":90,}')}`],
    ["no fence around it", '{"passed": true, "winningLabel": "A", "score": 90'],
    [
      "words about one answer",
      `Answer A fails the restart check, B does not.\n${block('{"passed":true,}')}`,
    ],
  ])("is a pass for a passed field of true with %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS)).toBe("pass");
  });

  it.each([
    ["nothing about the verdict", "I looked at both answers."],
    ["an empty reply", ""],
    ["a pass only in words", "It passes."],
    ["the instruction repeated", "I should mark passed: true only if every check is met."],
    ["the example copied", block(verificationExample(["A", "B"]))],
    ["a condition", "If the round fails, the voices try again."],
    ["a failure denied", "The round did not fail. Nothing in this verdict is failing."],
    ["one answer that fails", "Answer A fails the restart check."],
    ["words against the field", `This round fails.\n${block('{"passed":true,}')}`],
    ["two fields that differ", block('{"passed":false,"checks":[{"passed":true}],}')],
  ])("is unclear for %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS)).toBe("unclear");
  });
});

describe("an unreadable verdict", () => {
  const expected = { labels: ["A", "B"], acceptanceChecks: ["Survives restart"] };
  const parse = (reply: string) => parseCouncilVerificationBlock(reply, expected);

  it("that fails the round holds its words against a later pass", () => {
    const reply = `Neither answer survives a restart.\nI fail this round.\n${block('{"passed":false,}')}`;

    expect(parse(reply)).toMatchObject({
      ok: false,
      objections: {
        requiredFixes: ["Neither answer survives a restart. I fail this round."],
        unmetChecks: [],
      },
    });
    expect(parse(reply)).not.toHaveProperty("unclear");
  });

  it("that fails the round without a word still holds the failure", () => {
    expect(parse(block('{"passed":false,"score":"twenty"}'))).toMatchObject({
      objections: { requiredFixes: [], unmetChecks: [] },
    });
  });

  it("says when it cannot tell which way the verdict went", () => {
    expect(parse("I looked at both answers.")).toMatchObject({ ok: false, unclear: true });
    expect(parse(block('{"passed":true,}'))).not.toHaveProperty("unclear");
  });

  it("is not unclear when it asked for a fix", () => {
    const reply = block('{"requiredFixes":["bound the cache"],}');
    expect(parse(reply)).toMatchObject({ objections: { requiredFixes: ["bound the cache"] } });
    expect(parse(reply)).not.toHaveProperty("unclear");
  });
});
