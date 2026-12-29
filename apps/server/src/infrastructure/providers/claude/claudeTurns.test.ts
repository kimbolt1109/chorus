import type { AdapterEvent, Failure } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClaudeTurns, countBackgroundAgents } from "./claudeTurns.js";

const MODEL = "haiku";
const AUTH_FAILURE: Failure = { class: "auth", message: "Sign in required", retryable: false };
const USAGE_FAILURE: Failure = {
  class: "usage_limit",
  message: "Usage limit reached",
  retryable: true,
};

afterEach(() => vi.useRealTimers());

describe("Claude turn state", () => {
  it("deduplicates a result by index when its UUID changes", () => {
    const events: AdapterEvent[] = [];
    const turns = new ClaudeTurns((event) => events.push(event));
    turns.start("first");
    const first = turns.result({ result_index: 0, uuid: "original" }, MODEL, undefined);
    if (first === undefined) throw new Error("Expected the first result to settle a turn");
    turns.finish(first);

    turns.start("second");
    expect(turns.result({ result_index: 0, uuid: "duplicate" }, MODEL, undefined)).toBeUndefined();
    expect(turns.running).toBe(true);
    const second = turns.result({ result_index: 1, uuid: "second" }, MODEL, undefined);
    if (second === undefined) throw new Error("Expected the second result to settle a turn");
    turns.finish(second);
    expect(events.filter((event) => event.type === "turn.terminal")).toHaveLength(2);
    expect(turns.running).toBe(false);
  });

  it("classifies aborted results as interruptions before fatal failures", () => {
    const turns = new ClaudeTurns(vi.fn());
    turns.start();
    expect(turns.result({ terminal_reason: "aborted_tools" }, MODEL, AUTH_FAILURE)).toMatchObject({
      type: "turn.terminal",
      status: "interrupted",
      sessionReusable: true,
      failure: undefined,
    });
  });

  it("keeps a session reusable for a usage failure and ends reuse for an auth failure", () => {
    const turns = new ClaudeTurns(vi.fn());
    turns.start();
    const retryable = turns.result({ result_index: 0 }, MODEL, USAGE_FAILURE);
    expect(retryable).toMatchObject({
      status: "failed",
      sessionReusable: true,
      failure: USAGE_FAILURE,
    });
    if (retryable === undefined) throw new Error("Expected a usage failure");
    turns.finish(retryable);

    turns.start();
    expect(turns.result({ result_index: 1 }, MODEL, AUTH_FAILURE)).toMatchObject({
      status: "failed",
      sessionReusable: false,
      failure: AUTH_FAILURE,
    });
  });

  it("starts the result timer on acknowledgement and clears it on a native terminal", async () => {
    vi.useFakeTimers();
    const turns = new ClaudeTurns(vi.fn());
    turns.start();
    let acknowledge: (() => void) | undefined;
    const response = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const cancelApprovals = vi.fn();
    const settleLocally = vi.fn();

    const interrupt = turns.interrupt(() => response, cancelApprovals, settleLocally);
    expect(turns.interrupting).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(cancelApprovals).not.toHaveBeenCalled();
    expect(settleLocally).not.toHaveBeenCalled();

    if (acknowledge === undefined) throw new Error("Expected a pending acknowledgement");
    acknowledge();
    await interrupt;
    expect(cancelApprovals).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(9_999);
    expect(settleLocally).not.toHaveBeenCalled();

    const terminal = turns.result({}, MODEL, undefined);
    if (terminal === undefined) throw new Error("Expected a native terminal");
    expect(terminal.status).toBe("interrupted");
    turns.finish(terminal);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(settleLocally).not.toHaveBeenCalled();
  });

  it("settles locally if the interrupt request is rejected", async () => {
    vi.useFakeTimers();
    const events: AdapterEvent[] = [];
    const turns = new ClaudeTurns((event) => events.push(event));
    turns.start();
    const error = new Error("Interrupt refused");
    const cancelApprovals = vi.fn();
    const settleLocally = vi.fn(() => {
      turns.finish({ type: "turn.terminal", status: "interrupted", sessionReusable: false });
    });

    await expect(
      turns.interrupt(() => Promise.reject(error), cancelApprovals, settleLocally),
    ).rejects.toBe(error);
    expect(settleLocally).toHaveBeenCalledTimes(1);
    expect(cancelApprovals).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(events.at(-1)).toMatchObject({
      type: "turn.terminal",
      status: "interrupted",
      sessionReusable: false,
    });
  });

  it("ignores an interrupt rejection for a turn that has already ended", async () => {
    const turns = new ClaudeTurns(vi.fn());
    turns.start();
    let rejectRequest: ((error: Error) => void) | undefined;
    const response = new Promise<void>((_resolve, reject) => {
      rejectRequest = reject;
    });
    const settleLocally = vi.fn();

    const interrupt = turns.interrupt(() => response, vi.fn(), settleLocally);
    const terminal = turns.result({}, MODEL, undefined);
    if (terminal === undefined) throw new Error("Expected a native terminal");
    turns.finish(terminal);
    turns.start();

    const error = new Error("Late interrupt rejection");
    if (rejectRequest === undefined) throw new Error("Expected a pending interrupt");
    rejectRequest(error);
    await expect(interrupt).rejects.toBe(error);
    expect(settleLocally).not.toHaveBeenCalled();
    expect(turns.running).toBe(true);
    expect(turns.interrupting).toBe(false);
  });
});

describe("countBackgroundAgents", () => {
  it("counts agents and leaves shell commands out", () => {
    const tasks = [{ task_type: "local_agent" }, { task_type: "local_bash" }, {}];

    expect(countBackgroundAgents(tasks)).toBe(2);
  });

  it("counts a background workflow, whose agents can still be editing files", () => {
    expect(countBackgroundAgents([{ task_type: "local_workflow" }])).toBe(1);
  });
});
