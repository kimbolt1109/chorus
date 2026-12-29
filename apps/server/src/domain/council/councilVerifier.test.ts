import { CouncilSchema, reduceCouncil } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CouncilTurnRequest, CouncilTurnRunner } from "./councilPorts.js";
import { CouncilService, InMemoryCouncilStore } from "./councilService.js";

const CHECKS = ["Survives a restart", "Bounded memory"];
const fenced = (tag: string, body: string) => `\`\`\`uriel-${tag}\n${body}\n\`\`\``;
const block = (tag: string, value: unknown) => fenced(tag, JSON.stringify(value));

const PASS = {
  passed: true,
  winningLabel: "A",
  score: 95,
  checks: CHECKS.map((check) => ({ check, met: true, evidence: "seen" })),
  requiredFixes: [],
};
const PASSES = block("verification", PASS);
const UNCLEAR = "I looked at both answers.";

/** A fugu run whose verifier gives `turns` in order, then passes. A null turn throws. */
async function runFugu(turns: readonly (string | null)[]) {
  const verifierCalls: CouncilTurnRequest[] = [];
  const calls: CouncilTurnRequest[] = [];
  let sessions = 0;
  const replyTo = (request: CouncilTurnRequest): string => {
    if (request.role === "thinker") {
      return block("plan", { summary: "s", subproblems: ["a"], acceptanceChecks: CHECKS });
    }
    if (request.role === "chair") {
      return block("decision", {
        recommendation: "Ship it",
        agreement: "majority",
        confidence: "high",
      });
    }
    if (request.role === "verifier") {
      const scripted = verifierCalls.length < turns.length ? turns[verifierCalls.length] : PASSES;
      verifierCalls.push(request);
      if (typeof scripted !== "string") throw new Error("verifier out of quota");
      return scripted;
    }
    if (request.prompt.includes("anonymous peer cross-check")) {
      const ranking = [request.seatId === "seat-voice-a" ? "B" : "A"];
      return block("critique", { ranking, changedPosition: false });
    }
    return block("answer", { position: "Use a cache", confidence: "high" });
  };
  const turnRunner: CouncilTurnRunner = {
    canResume: () => true,
    async runTurn(request) {
      calls.push(request);
      const threadId = request.threadId ?? `s-${(sessions += 1)}`;
      return { rawText: replyTo(request), inputTokens: 1, outputTokens: 1, threadId };
    },
  };
  const store = new InMemoryCouncilStore();
  const service = new CouncilService({ turnRunner, store });
  const model = (profileId: string) => ({ profileId, model: "m" });
  const { council } = await service.run({
    question: "Cache?",
    format: "fugu",
    voices: [{ model: model("a") }, { model: model("b") }],
    verifier: model("v"),
  });
  expect(reduceCouncil(store.listEvents(council.id))).toEqual(council);
  expect(CouncilSchema.parse(council)).toEqual(council);
  const verdicts = council.verifications.map((entry) => [entry.round, entry.block.passed]);
  return { council, calls, verifierCalls, verdicts };
}

describe("a first verdict that fails the round and cannot be read", () => {
  it.each([
    [
      "a passed field of false in broken JSON",
      `Neither answer survives a restart.\n${fenced("verification", '{"passed":false,"checks":[ }')}`,
    ],
    ["only words", "Neither answer survives a restart. This round FAILS and must be redone."],
    [
      "a score written as text",
      `Neither answer survives a restart.\n${block("verification", { passed: false, score: "twenty" })}`,
    ],
    [
      "a contraction",
      "This round doesn't pass: too much is lost. Neither answer survives a restart.",
    ],
    ["the verdict first", "Not passed. Neither answer survives a restart."],
    [
      "the answers named",
      "The answers do not pass verification: no. Neither answer survives a restart.",
    ],
    ["a verdict line", "Verdict is: FAIL. Neither answer survives a restart."],
    ["a status line", "Status: FAILED. Neither answer survives a restart."],
  ])("is never repaired into a pass, with %s", async (_what, first) => {
    const { council, calls, verifierCalls, verdicts } = await runFugu([first, PASSES]);

    expect(verdicts).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]?.rawText).toBe(first);
    expect(verifierCalls).toHaveLength(3);
    const told = calls.filter(
      (call) => call.role === "voice" && call.prompt.includes("Neither answer survives a restart."),
    );
    expect(told.map((call) => call.seatId)).toEqual(["seat-voice-a", "seat-voice-b"]);
  });
});

describe("a round held as failed", () => {
  const LOST = "Neither answer survives a restart. I fail this round.";
  const BETTER = block("verification", {
    ...PASS,
    passed: false,
    score: 30,
    requiredFixes: ["bound the memory"],
  });

  it.each([
    ["its own score", `${LOST}\n${fenced("verification", '{"passed":false,"score":10,}')}`, 10],
    ["0 when it gave none", LOST, 0],
  ])(
    "is scored by the reply that failed it, with %s, not by the repair",
    async (_what, first, score) => {
      const { council, verdicts } = await runFugu([first, PASSES, BETTER]);

      expect(verdicts).toEqual([
        [1, false],
        [2, false],
      ]);
      expect(council.verifications.map((entry) => entry.block.score)).toEqual([score, 30]);
      expect(council.decision?.round).toBe(2);
    },
  );

  it("keeps the first score when the repair passes the round and still asks for a fix", async () => {
    const half = block("verification", { ...PASS, requiredFixes: ["bound the memory"] });

    const { council } = await runFugu([LOST, half, BETTER]);

    expect(council.verifications[0]?.block).toMatchObject({ passed: false, score: 0 });
    expect(council.decision?.round).toBe(2);
  });

  it.each([
    ["cannot be read", "sorry"],
    ["fails", null],
  ])("stays failed when its repair %s, and the next round is told", async (_what, repair) => {
    const first = `${LOST}\n${fenced("verification", '{"passed":false,"score":10,"checks":[ }')}`;

    const { council, calls, verdicts } = await runFugu([first, repair, PASSES]);

    expect(verdicts).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]).toMatchObject({
      rawText: first,
      block: { passed: false, winningLabel: null, score: 10, checks: [], requiredFixes: [LOST] },
    });
    const told = calls.filter((call) => call.role === "voice" && call.prompt.includes(LOST));
    expect(told).toHaveLength(2);
  });

  it("names the checks its reply called unmet when there is no repair", async () => {
    const unmet = { check: CHECKS[1], met: false, evidence: "grows" };
    const first = fenced("verification", `${JSON.stringify({ checks: [unmet] }).slice(0, -1)},}`);

    const { council } = await runFugu([first, "sorry", PASSES]);

    expect(council.verifications[0]?.block).toMatchObject({
      passed: false,
      checks: [{ check: CHECKS[1], met: false }],
    });
  });
});

describe("a pass in round 2 that mentions how round 1 failed", () => {
  const FAILS = block("verification", {
    ...PASS,
    passed: false,
    score: 40,
    requiredFixes: ["cite a source"],
  });
  const HISTORY = "Round 1 failed because no source was cited. That is fixed now.";

  it.each([
    ["without a block", `${HISTORY} Answer A meets every check, so this is a pass.`],
    [
      "with keys that lack quotes",
      `${HISTORY}\n${fenced("verification", "{passed: true, score: 95}")}`,
    ],
  ])("is repaired and stays a pass, %s", async (_what, reply) => {
    const { council, verifierCalls, verdicts } = await runFugu([FAILS, reply, PASSES]);

    expect(verdicts).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[1]?.block.requiredFixes).toEqual([]);
    expect(verifierCalls).toHaveLength(3);
    expect(verifierCalls[2]?.prompt).toContain("did not contain a valid");
  });
});

describe("a first verdict that is unclear", () => {
  it("is asked of one fresh verifier with the original question", async () => {
    const { council, verifierCalls, verdicts } = await runFugu([UNCLEAR, PASSES]);

    expect(verdicts).toEqual([[1, true]]);
    expect(verifierCalls).toHaveLength(2);
    expect(verifierCalls[1]?.prompt).toBe(verifierCalls[0]?.prompt);
    expect(verifierCalls.map((call) => call.threadId)).toEqual([null, null]);
    const seat = council.seats.find((entry) => entry.role === "verifier");
    expect(seat).toMatchObject({ status: "done", absentReason: null });
    expect(council.verifications[0]?.rawText).toBe(PASSES);
  });

  it("lets the fresh verifier repair a pass with a small mistake", async () => {
    const slip = block("verification", { ...PASS, score: 92.5 });

    const { verifierCalls, verdicts } = await runFugu([UNCLEAR, slip, PASSES]);

    expect(verdicts).toEqual([[1, true]]);
    expect(verifierCalls).toHaveLength(3);
    expect(verifierCalls[2]?.prompt).toContain("did not contain a valid");
  });

  it("does not let the fresh verifier's failure be repaired into a pass", async () => {
    const { verdicts } = await runFugu([UNCLEAR, "This round fails.", PASSES]);

    expect(verdicts).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it.each([
    ["is unclear too", UNCLEAR],
    ["fails", null],
  ])("leaves the round unverified when the fresh verifier %s", async (_what, second) => {
    const { council, verifierCalls, verdicts } = await runFugu([UNCLEAR, second]);

    expect(verdicts).toEqual([]);
    expect(verifierCalls).toHaveLength(2);
    expect(council.seats.find((entry) => entry.role === "verifier")?.status).toBe("absent");
    expect(council.status).toBe("decided");
  });
});

it("repairs a pass with a small mistake in the same session", async () => {
  const slip = block("verification", { ...PASS, score: 92.5 });

  const { verifierCalls, verdicts } = await runFugu([slip, PASSES]);

  expect(verdicts).toEqual([[1, true]]);
  expect(verifierCalls).toHaveLength(2);
  expect(verifierCalls[1]?.threadId).not.toBeNull();
  expect(verifierCalls[1]?.prompt).toContain("did not contain a valid");
});
