import type { AdapterEvent, TurnItem } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { LOST_SESSION_CODE } from "@/domain/providers/lostSession.js";

import { followReopening, reopeningOf, type SessionReopening } from "./sessionReopening.js";

const reopening = (): SessionReopening => ({
  runId: "run-1",
  tool: "claude",
  resumed: true,
  startedMs: null,
});

const said = (item: Partial<TurnItem>): AdapterEvent => ({
  type: "item.updated",
  item: { id: "i1", status: "running", text: "Hi", ...item } as TurnItem,
});

const ended = (code: string): AdapterEvent => ({
  type: "turn.terminal",
  status: "failed",
  failure: { class: "validation_error", code, message: "No", retryable: false },
  sessionReusable: false,
});

describe("opening a session", () => {
  const opened = { runId: "run-1", tool: "claude", resumed: false };
  const running = { ...reopening(), startedMs: 100 };

  it("is a reopening only after a rest", () => {
    expect(reopeningOf({ isAtRest: false, reopening: null }, opened)).toBeNull();
    expect(reopeningOf({ isAtRest: true, reopening: null }, opened)).toEqual({
      ...opened,
      startedMs: null,
    });
  });

  it("goes on with the same reopening when the message is sent to a second session", () => {
    expect(reopeningOf({ isAtRest: false, reopening: running }, opened)).toEqual({
      ...opened,
      startedMs: 100,
    });
  });

  it("takes nothing over from another message that never got an answer", () => {
    const other = { ...running, runId: "run-0" };
    expect(reopeningOf({ isAtRest: false, reopening: other }, opened)).toBeNull();
    expect(reopeningOf({ isAtRest: true, reopening: other }, opened)?.startedMs).toBeNull();
  });
});

describe("timing a session that comes back from rest", () => {
  it("reports when the turn started and when the tool first answered", () => {
    const state = reopening();
    expect(followReopening(state, { type: "turn.started" }, 900)).toBeNull();
    expect(followReopening(state, said({ type: "assistant_message" }), 2_500)).toEqual({
      tool: "claude",
      resumed: true,
      startedMs: 900,
      answeredMs: 2_500,
    });
  });

  it("does not take the owner's own message, or news about the session, for an answer", () => {
    const state = reopening();
    expect(followReopening(state, said({ type: "user_message" }), 10)).toBeNull();
    expect(followReopening(state, { type: "alive" }, 20)).toBeNull();
    expect(followReopening(state, { type: "session.updated", status: "running" }, 30)).toBeNull();
  });

  it("goes on past a lost session, and ends with any other failure", () => {
    const state = reopening();
    expect(followReopening(state, { type: "turn.started" }, 100)).toBeNull();
    expect(followReopening(state, ended(LOST_SESSION_CODE), 200)).toBeNull();
    expect(followReopening(state, { type: "turn.started" }, 300)).toBeNull();
    expect(followReopening(state, ended("overloaded"), 400)).toMatchObject({
      startedMs: 100,
      answeredMs: 400,
    });
  });
});
