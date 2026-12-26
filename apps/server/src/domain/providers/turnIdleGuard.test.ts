import { DEFAULT_PREFERENCES, type AdapterEvent } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { idleFailure, TurnIdleGuard, turnIdleLimits } from "./turnIdleGuard.js";

const MINUTE = 60_000;

const text: AdapterEvent = {
  type: "item.updated",
  item: { id: "m1", type: "assistant_message", status: "running", text: "a", streaming: true },
};
const command = (status: "running" | "completed"): AdapterEvent => ({
  type: "item.updated",
  item: { id: "c1", type: "command", status, command: "pnpm test", outputTruncated: false },
});
const asked: AdapterEvent = {
  type: "request.opened",
  request: {
    kind: "question",
    id: "q1",
    title: "Which?",
    questions: [],
    openedAt: "2026-12-26T00:00:00.000Z",
  },
};
const answered: AdapterEvent = { type: "request.resolved", requestId: "q1", outcome: "answered" };

function watch(limits = { idleMs: 10 * MINUTE, commandMs: 60 * MINUTE }) {
  const onStall = vi.fn();
  const guard = new TurnIdleGuard(() => limits, onStall);
  const wait = (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE);
  return { guard, onStall, wait };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("TurnIdleGuard", () => {
  it("fires once when a turn says nothing for the whole limit", () => {
    const { onStall, wait } = watch();

    wait(9);
    expect(onStall).not.toHaveBeenCalled();
    wait(1);
    wait(100);

    expect(onStall).toHaveBeenCalledExactlyOnceWith(10 * MINUTE);
  });

  it("starts over on every adapter event", () => {
    const { guard, onStall, wait } = watch();

    wait(9);
    guard.observe(text);
    wait(9);
    guard.observe({ type: "output.delta", itemId: "c1", text: "." });
    wait(9);

    expect(onStall).not.toHaveBeenCalled();
  });

  it("waits for a person as long as a request is open, then allows a full window", () => {
    const { guard, onStall, wait } = watch();

    guard.observe(asked);
    wait(500);
    guard.observe(text);
    wait(500);
    expect(onStall).not.toHaveBeenCalled();
    guard.observe(answered);
    wait(9);
    expect(onStall).not.toHaveBeenCalled();
    wait(1);

    expect(onStall).toHaveBeenCalledOnce();
  });

  it("allows the longer limit while a command runs and returns to the short one after", () => {
    const { guard, onStall, wait } = watch();

    guard.observe(command("running"));
    wait(59);
    expect(onStall).not.toHaveBeenCalled();
    guard.observe(command("completed"));
    wait(10);

    expect(onStall).toHaveBeenCalledExactlyOnceWith(10 * MINUTE);
  });

  it("allows the longer limit while background agents run", () => {
    const { guard, onStall, wait } = watch();

    guard.observe({ type: "background.updated", pendingCount: 1 });
    wait(59);
    expect(onStall).not.toHaveBeenCalled();
    wait(1);

    expect(onStall).toHaveBeenCalledExactlyOnceWith(60 * MINUTE);
  });

  it("does not count a background shell command as an agent", () => {
    const { guard, onStall, wait } = watch();

    guard.observe({ type: "background.updated", pendingCount: 1, agentCount: 0 });
    wait(10);

    expect(onStall).toHaveBeenCalledOnce();
  });

  it("never fires once stopped, or when the limit is zero", () => {
    const stopped = watch();
    stopped.guard.stop();
    stopped.guard.observe(text);
    const unlimited = watch({ idleMs: 0, commandMs: 0 });

    vi.advanceTimersByTime(10_000 * MINUTE);

    expect(stopped.onStall).not.toHaveBeenCalled();
    expect(unlimited.onStall).not.toHaveBeenCalled();
  });
});

describe("turnIdleLimits", () => {
  it("reads both limits from the preferences, with generous defaults", () => {
    expect(turnIdleLimits(DEFAULT_PREFERENCES)).toEqual({
      idleMs: 30 * MINUTE,
      commandMs: 120 * MINUTE,
    });
  });
});

describe("idleFailure", () => {
  it("says how long the agent was silent and may be retried", () => {
    expect(idleFailure(30 * MINUTE)).toMatchObject({
      code: "turn_idle_timeout",
      retryable: true,
      message: expect.stringContaining("30 minutes"),
    });
  });
});
