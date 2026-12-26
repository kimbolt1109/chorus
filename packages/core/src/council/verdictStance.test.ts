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
    ["the round doesn't pass", "This round doesn't pass: neither answer survives a restart."],
    ["a typed apostrophe", "This round isn\u2019t a pass."],
    ["not passed", "Not passed. Neither answer survives a restart."],
    ["a failure first", "**FAILED** - neither answer survives a restart."],
    ["the answers do not pass", "The answers do not pass verification: nothing is bounded."],
    ["both answers fail", "Both answers fail."],
    ["a verdict after a colon", "Verdict is: FAIL. Nothing is bounded."],
    ["a status line", "Status: FAILED. Nothing is bounded."],
    ["an overall line", "Checks: 1 of 2.\n**Overall:** fail"],
    ["an outcome line", "The outcome is a fail."],
    ["I must fail these answers", "I must fail these answers: check 1 is not met."],
    ["I cannot approve any", "I cannot approve any of these answers."],
    ["this is not a pass", "One check is unmet, so this is not a pass."],
    ["the round won't pass", "This round won't pass, and I can't pass this round."],
    ["a result of the verification", "Verification result: FAIL"],
    ["a passed field of no", "Passed: no\nScore: 40"],
    ["a reason with a condition", "This round fails: if the server restarts, the queue is lost."],
    ["a conclusion", "If the server restarts the queue is lost, so this round fails."],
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
    ["keys without quotes", block('{passed: true, winningLabel: "A", score: 90}')],
    ["two answers failing the round", `B and C fail this round.\n${block('{"passed":true,}')}`],
    ["the other answers failing", `The other answers fail.\n${block('{"passed":true,}')}`],
  ])("is a pass for a passed field of true with %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS)).toBe("pass");
  });

  it("is a pass when the words say that the round passes", () => {
    expect(readVerdictStance("Every check is met. This round passes.", TAGS)).toBe("pass");
    expect(readVerdictStance("**Verdict: PASS**", TAGS)).toBe("pass");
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
    ["a rule about the round", "If any check is unmet, the round fails."],
    ["a doubt", "I don't think this round fails."],
    ["a failover", "The result fails over cleanly to the replica."],
    ["a failed check of one answer", "Failed: B, C"],
    ["two answers named by letter", "Answers B and C do not pass verification."],
    ["words both ways", "This round fails on speed. Still, this is a pass."],
    ["a sentence about passing data", "The answers do not pass user input to the shell."],
    ["two fields that differ", block('{"passed":false,"checks":[{"passed":true}],}')],
  ])("is unclear for %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS)).toBe("unclear");
  });
});

describe("readVerdictStance in a later round", () => {
  const FIXED = "Round 1 failed because no source was cited. Answer A now cites one.";

  it.each([
    ["with a broken block", `${FIXED}\n${block('{"passed":true,"score":95,}')}`],
    ["with keys without quotes", `${FIXED}\n${block("{passed: true, score: 95}")}`],
    ["only in words", `${FIXED} Every check is met, so this is a pass.`],
    ["naming the previous round", `The previous round failed.\n${block('{"passed":true,}')}`],
    ["naming the first round", `The first round's verdict was FAIL.\n${block('{"passed":true,}')}`],
    ["naming a check of it", `Both answers failed in round 1.\n${block('{"passed":true,}')}`],
  ])("is a pass that mentions the failure of an earlier one, %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS, 2)).toBe("pass");
  });

  it.each([
    ["by its number", "Round 1 failed, and round 2 still fails."],
    ["beside the last one", "Unlike the previous round, this round fails on speed."],
    ["with the same verdict", "Verdict: FAIL, same as round 1."],
  ])("is a failure when it names its own round, %s", (_what, reply) => {
    expect(readVerdictStance(reply, TAGS, 2)).toBe("fail");
  });

  it("is unclear when only an earlier round is said to have failed", () => {
    expect(readVerdictStance("Round 1 failed.", TAGS, 2)).toBe("unclear");
    expect(readVerdictStance("Round 1 failed.", TAGS, 1)).toBe("fail");
    expect(readVerdictStance("The first round fails.", TAGS, 1)).toBe("fail");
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

  it.each([
    ["a field", block('{"passed":false,"score":10,}'), 10],
    ["a field written as text", block('{"passed":false,"score":"40"}'), 40],
    ["a fraction", block('{"passed":false,"score":12.5}'), 13],
    ["more than there is", block('{"passed":false,"score":950}'), 100],
    ["a line of its own", "This round fails.\n**Score:** 10/100", 10],
    ["nothing", "This round fails.", null],
    ["words", block('{"passed":false,"score":"twenty"}'), null],
    ["the score of another round", "This round fails. In round 1 I gave the score: 95.", null],
  ])("that fails the round is held with its own score, from %s", (_what, reply, score) => {
    expect(parse(reply)).toMatchObject({ objections: { score } });
  });

  it("holds nothing for a failure of an earlier round", () => {
    const reply = `Round 1 failed.\n${block('{"passed":true,}')}`;

    expect(parseCouncilVerificationBlock(reply, { ...expected, round: 2 })).not.toHaveProperty(
      "objections",
    );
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
