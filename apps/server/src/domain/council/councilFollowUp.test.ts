import { ConflictError, ProviderError, reduceCouncil } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CouncilTurnRequest, CouncilTurnRunner } from "@/domain/council/councilPorts.js";
import { CouncilService, InMemoryCouncilStore } from "@/domain/council/councilService.js";

const fenced = (tag: string, value: unknown) =>
  `Because.\n\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``;

const CROSS_CHECK = "anonymous peer cross-check";
const LOST = new ProviderError({
  class: "validation_error",
  code: "resume_target_not_found",
  message: "No conversation found",
  retryable: false,
});
const SPENT = new ProviderError({
  class: "usage_limit",
  code: "usage_limit",
  message: "You have hit your usage limit",
  retryable: true,
});

/** Seats keep their sessions until a test makes `failure` return an error for a turn. */
function setUp() {
  const calls: CouncilTurnRequest[] = [];
  const state = {
    failure: (() => null) as (request: CouncilTurnRequest) => Error | null,
    sessions: 0,
    decisions: 0,
  };
  const replyTo = ({ prompt }: CouncilTurnRequest): string => {
    if (prompt.includes("uriel-decision")) {
      state.decisions += 1;
      return fenced("uriel-decision", {
        recommendation: `Recommendation ${state.decisions}`,
        reasons: [`Reason ${state.decisions}`],
        agreement: "unanimous",
        confidence: "high",
      });
    }
    if (prompt.includes(CROSS_CHECK)) {
      const own = /You are Voice (\w)/.exec(prompt)?.[1];
      return fenced("uriel-critique", {
        ranking: ["A", "B"].filter((label) => label !== own),
        changedPosition: false,
      });
    }
    return fenced("uriel-answer", { position: "Yes", confidence: "high", keyPoints: [] });
  };
  const turnRunner: CouncilTurnRunner = {
    canResume: () => true,
    async runTurn(request) {
      calls.push(request);
      const failure = state.failure(request);
      if (failure !== null) throw failure;
      const threadId = request.threadId ?? `s-${(state.sessions += 1)}`;
      return { rawText: replyTo(request), inputTokens: 1, outputTokens: 1, threadId };
    },
  };
  const store = new InMemoryCouncilStore();
  const service = new CouncilService({ turnRunner, store });
  const ask = (question: string, format: "quick_poll" | "council" | "debate" = "quick_poll") =>
    service.run({
      question,
      format,
      voices: [
        { model: { profileId: "claude", model: "a" } },
        { model: { profileId: "codex", model: "b" } },
      ],
    });
  return { service, store, calls, state, ask };
}

const voicePrompt = (calls: readonly CouncilTurnRequest[], question: string) =>
  calls.find((call) => call.role === "voice" && call.prompt.includes(question))?.prompt ?? "";

describe("a round asked for by a device without write access", () => {
  const isRestricted = (request: CouncilTurnRequest) => request.withoutWriteAccess === true;

  it("says so in every turn of that round, and in no turn of the owner's next one", async () => {
    const { service, calls, ask } = setUp();
    const { council } = await ask("Which store?");
    expect(calls.some(isRestricted)).toBe(false);
    calls.length = 0;

    await service.followUp(council.id, "And for backups?", { withoutWriteAccess: true });
    expect(calls.length).toBeGreaterThan(2);
    expect(calls.every(isRestricted)).toBe(true);
    calls.length = 0;

    await service.followUp(council.id, "And in the cloud?");
    expect(calls.some(isRestricted)).toBe(false);
  });
});

describe("a follow-up after the tools dropped their sessions", () => {
  it("is decided on new sessions, with one extra turn for each seat", async () => {
    const { service, store, calls, state, ask } = setUp();
    const { council } = await ask("Which store?");
    const old = council.seats.map((seat) => seat.threadId);
    state.failure = (request) => (old.includes(request.threadId ?? null) ? LOST : null);
    calls.length = 0;

    const next = await service.followUp(council.id, "And for backups?");

    expect(next).toMatchObject({ status: "decided", error: null });
    expect(next.decision?.fallbackChair).toBe(false);
    for (const seat of next.seats) {
      const turns = calls.filter((call) => call.seatId === seat.seatId);
      expect(turns.map((turn) => turn.threadId === null)).toEqual([false, true]);
      expect(turns[1]?.prompt).toContain("Recommendation 1");
      expect(old).not.toContain(seat.threadId);
    }
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(next);
  });

  it("does not pay twice for any other failure", async () => {
    const { service, calls, state, ask } = setUp();
    const { council } = await ask("Which store?");
    state.failure = () => SPENT;
    calls.length = 0;

    const next = await service.followUp(council.id, "And for backups?");

    expect(next.status).toBe("failed");
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["cross-check", "council", CROSS_CHECK],
    ["rebuttal", "debate", "Round 1 Debate Positions"],
  ] as const)("gives a voice its own answer back in the %s", async (_what, format, mark) => {
    const { calls, state, ask } = setUp();
    state.failure = (request) =>
      request.prompt.includes(mark) && (request.threadId ?? null) !== null ? LOST : null;

    await ask("Which store?", format);

    const [held, fresh] = calls.filter(
      (call) => call.seatId === "seat-voice-a" && call.prompt.includes(mark),
    );
    expect(held?.prompt).toMatch(/already in this conversation|earlier in this conversation/);
    expect(fresh?.prompt).not.toMatch(/already in this conversation|earlier in this conversation/);
    expect(fresh?.prompt.match(/Because\./g)).toHaveLength(2);
  });
});

describe("a follow-up that failed", () => {
  it("can be asked again, because the decision is still stored", async () => {
    const { service, store, calls, state, ask } = setUp();
    const { council } = await ask("Which store?");
    state.failure = () => SPENT;
    const failed = await service.followUp(council.id, "And for backups?");
    expect(failed.status).toBe("failed");
    expect(failed.decision?.block.recommendation).toBe("Recommendation 1");
    state.failure = () => null;

    const again = await service.followUp(council.id, "Where do backups go?");

    expect(again).toMatchObject({ status: "decided", round: 3, error: null });
    const prompt = voicePrompt(calls, "Where do backups go?");
    expect(prompt).toMatch(/Which store\?\nRecommendation: Recommendation 1/);
    expect(prompt).toMatch(/And for backups\?\nNot answered/);
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(again);
  });

  it("is refused when the council never reached a decision", async () => {
    const { service, state, ask } = setUp();
    state.failure = () => SPENT;
    const { council } = await ask("Which store?");

    await expect(service.followUp(council.id, "And for backups?")).rejects.toThrow(ConflictError);
  });
});

it("tells the voices on the third question what was recommended on the first two", async () => {
  const { service, calls, ask } = setUp();
  const { council } = await ask("Which store?");
  await service.followUp(council.id, "And for backups?");
  await service.followUp(council.id, "What do we build?");

  const prompt = voicePrompt(calls, "What do we build?");

  expect(prompt).toContain("Recommendation 1");
  expect(prompt).toContain("Recommendation 2");
  expect(prompt).toContain("Reason 2");
  expect(prompt).not.toContain("Reason 1");
});
