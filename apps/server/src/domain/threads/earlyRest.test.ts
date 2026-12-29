import { describe, expect, it, vi } from "vitest";

import type { Logger } from "@/lib/logger.js";

import {
  EARLY_REST_PAUSE_MS,
  EARLY_REST_QUIET_MS,
  EarlyRest,
  type EarlyRestFacts,
} from "./earlyRest.js";

const MINUTE = 60_000;
const START = 100 * MINUTE;

function quiet(
  threadId: string,
  quietMs: number,
  overrides: Partial<EarlyRestFacts> = {},
): EarlyRestFacts {
  return {
    threadId,
    lastActivityMs: START - quietMs,
    hasSession: true,
    busy: false,
    backgroundPending: 0,
    canResume: true,
    hasOpenRequest: false,
    hasStandingApproval: false,
    ...overrides,
  };
}

function setUp(given: EarlyRestFacts[]) {
  let sessions = given;
  const time = { now: START };
  const info = vi.fn();
  const rest = vi.fn((threadId: string) => {
    sessions = sessions.filter((session) => session.threadId !== threadId);
    return Promise.resolve(true);
  });
  const early = new EarlyRest({
    sessions: () => sessions,
    rest,
    nowMs: () => time.now,
    logger: { debug: vi.fn(), info, warn: vi.fn(), error: vi.fn() } as unknown as Logger,
  });
  return { early, info, rest, time, reopen: (facts: EarlyRestFacts) => sessions.push(facts) };
}

const never = () => false;

describe("resting quiet sessions early", () => {
  it("takes the longest quiet first and stops as soon as there is enough", async () => {
    const { early, rest } = setUp([
      quiet("four", 4 * MINUTE),
      quiet("nine", 9 * MINUTE),
      quiet("six", 6 * MINUTE),
    ]);
    const rested = await early.restUntil(() => rest.mock.calls.length >= 2, "short");
    expect(rested).toEqual(["nine", "six"]);
  });

  it("rests nothing when there is enough already", async () => {
    const { early, rest } = setUp([quiet("nine", 9 * MINUTE)]);
    expect(await early.restUntil(() => true, "short")).toEqual([]);
    expect(rest).not.toHaveBeenCalled();
  });

  it.each([
    ["was used a moment ago", { lastActivityMs: START - EARLY_REST_QUIET_MS + 1 }],
    ["is working", { busy: true }],
    ["has background work", { backgroundPending: 1 }],
    ["cannot be resumed", { canResume: false }],
    ["waits for an answer", { hasOpenRequest: true }],
    ["holds an approval for the rest of the session", { hasStandingApproval: true }],
  ])("leaves a session alone that %s", async (_what, facts) => {
    const { early, rest } = setUp([quiet("chat", 9 * MINUTE, facts)]);
    expect(await early.restUntil(never, "short")).toEqual([]);
    expect(rest).not.toHaveBeenCalled();
  });

  it("rests a thread at most once in ten minutes", async () => {
    const { early, time, reopen } = setUp([quiet("chat", 9 * MINUTE)]);
    expect(await early.restUntil(never, "short")).toEqual(["chat"]);
    reopen(quiet("chat", 0));

    time.now += EARLY_REST_PAUSE_MS - 1;
    expect(await early.restUntil(never, "short")).toEqual([]);
    time.now += 1;
    expect(await early.restUntil(never, "short")).toEqual(["chat"]);
  });

  it("goes on to the next session when one turns out to be in use", async () => {
    const { early, rest } = setUp([quiet("nine", 9 * MINUTE), quiet("four", 4 * MINUTE)]);
    rest.mockResolvedValueOnce(false);
    expect(await early.restUntil(never, "short")).toEqual(["four"]);
  });

  it("lets two callers take turns, so the second sees what the first one freed", async () => {
    const { early, rest } = setUp([quiet("nine", 9 * MINUTE), quiet("four", 4 * MINUTE)]);
    const isEnough = () => rest.mock.calls.length >= 1;
    const both = await Promise.all([
      early.restUntil(isEnough, "a"),
      early.restUntil(isEnough, "b"),
    ]);
    expect(both).toEqual([["nine"], []]);
  });

  it("writes one log line per session, with how long it was quiet and why", async () => {
    const { early, info } = setUp([quiet("nine", 9 * MINUTE)]);
    await early.restUntil(never, "free memory is low");
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[1]).toEqual({
      threadId: "nine",
      quietMs: 9 * MINUTE,
      reason: "free memory is low",
    });
  });
});
