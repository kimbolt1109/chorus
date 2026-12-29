import type { Failure } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import {
  retryTransientTurns,
  RETRY_BACKOFF_MS,
  sleepUnlessAborted,
  STEP_RETRY_MS,
  tryAgain,
  tryTwice,
} from "./transientRetry.js";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const STALLED: Failure = { class: "provider_error", message: "no sign of life", retryable: true };
const OVERLOADED: Failure = { ...STALLED, message: "overloaded", outage: true };

function outcome(failure: Failure | null): TeamTurnOutcome {
  const status = failure === null ? "completed" : "failed";
  return { runId: "r", status, finalText: "", failure, tokens: null };
}

function setup(...outcomes: TeamTurnOutcome[]) {
  const runTeamTurn = vi.fn<ThreadServicePort["runTeamTurn"]>();
  for (const next of outcomes) runTeamTurn.mockResolvedValueOnce(next);
  const slept: number[] = [];
  const retried: string[] = [];
  const threads = retryTransientTurns(
    {
      runTeamTurn,
      closeThreadSession: async (id: string) => void retried.push(`closed ${id}`),
    } as unknown as ThreadServicePort,
    {
      sleep: async (ms) => void slept.push(ms),
      now: () => NOW,
      onRetry: (threadId) => retried.push(threadId),
    },
  );
  const run = (signal?: AbortSignal) =>
    threads.runTeamTurn("t1", { text: "go", attachments: [] }, { signal });
  return { threads, run, runTeamTurn, slept, retried };
}

describe("tryTwice", () => {
  it("runs a step again, once and after a wait, when it fails", async () => {
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    const onRetry = vi.fn();
    const busy = new Error("busy");
    const step = vi.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce("done");

    await expect(tryTwice(step, { sleep, onRetry })).resolves.toBe("done");
    expect(slept).toEqual([STEP_RETRY_MS]);
    expect(onRetry).toHaveBeenCalledWith(busy);

    const broken = vi.fn().mockRejectedValue(busy);
    await expect(tryTwice(broken, { sleep })).rejects.toBe(busy);
    expect(broken).toHaveBeenCalledTimes(2);
  });

  it("does not run it again once it was aborted, before or during the wait", async () => {
    const busy = new Error("busy");
    const step = vi.fn().mockRejectedValue(busy);
    const controller = new AbortController();
    const sleep = async () => controller.abort();

    await expect(tryTwice(step, { sleep, signal: controller.signal })).rejects.toBe(busy);
    expect(step).toHaveBeenCalledTimes(1);
    await expect(tryTwice(step, { signal: controller.signal })).rejects.toBe(busy);
    expect(step).toHaveBeenCalledTimes(2);
  });
});

describe("tryAgain", () => {
  it("runs a step again after each pause until it works, or the pauses are over", async () => {
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    const busy = new Error("busy");
    const step = vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    step.mockResolvedValueOnce("done").mockRejectedValue(busy);

    await expect(tryAgain(step, [1, 2, 4], { sleep })).resolves.toBe("done");
    expect(slept).toEqual([1, 2]);

    await expect(tryAgain(step, [1, 2, 4], { sleep })).rejects.toBe(busy);
    expect(slept).toEqual([1, 2, 1, 2, 4]);
    expect(step).toHaveBeenCalledTimes(3 + 4);
  });
});

describe("retryTransientTurns", () => {
  it("tries a retryable failure once more after the backoff", async () => {
    const turn = setup(outcome(STALLED), outcome(null));

    await expect(turn.run()).resolves.toMatchObject({ status: "completed" });

    expect(turn.slept).toEqual([RETRY_BACKOFF_MS]);
    expect(turn.retried).toEqual(["t1"]);
  });

  it("returns the second failure rather than trying a third time", async () => {
    const turn = setup(outcome(STALLED), outcome(STALLED), outcome(null));

    await expect(turn.run()).resolves.toMatchObject({ status: "failed" });

    expect(turn.runTeamTurn).toHaveBeenCalledTimes(2);
  });

  it("leaves a provider that does not answer to the longer wait, unless somebody waits", async () => {
    const lost: Failure = { class: "transport_error", message: "no answer", retryable: true };
    for (const failure of [OVERLOADED, lost]) {
      const turn = setup(outcome(failure), outcome(null));
      await expect(turn.run()).resolves.toMatchObject({ failure });
      expect(turn.slept).toEqual([]);

      const asked = setup(outcome(failure), outcome(null));
      const input = { text: "go", attachments: [] };
      const answer = asked.threads.runTeamTurn("t1", input, { isAwaited: true });
      await expect(answer).resolves.toMatchObject({ status: "completed" });
    }
  });

  it("leaves alone a failure that is not retryable, and a turn that did not fail", async () => {
    const refused = setup(outcome({ ...STALLED, retryable: false }));
    const done = setup(outcome(null));
    const stopped = setup({ ...outcome(STALLED), status: "interrupted" });

    await refused.run();
    await done.run();
    await stopped.run();

    for (const turn of [refused, done, stopped]) {
      expect(turn.runTeamTurn).toHaveBeenCalledTimes(1);
      expect(turn.slept).toEqual([]);
    }
  });

  it("does not try again once the run is cancelled", async () => {
    const controller = new AbortController();
    const turn = setup(outcome(STALLED), outcome(null));
    controller.abort();

    await turn.run(controller.signal);

    expect(turn.runTeamTurn).toHaveBeenCalledTimes(1);
  });

  it("does not try again when the usage limit resets later than the backoff", async () => {
    const limit: Failure = { class: "usage_limit", message: "limit", retryable: true };
    const later = new Date(NOW + 3_600_000).toISOString();
    const turn = setup(outcome({ ...limit, resetsAt: later }), outcome(null));

    await turn.run();

    expect(turn.runTeamTurn).toHaveBeenCalledTimes(1);
  });

  it("passes every other call through to the threads it wraps", async () => {
    const turn = setup();

    await turn.threads.closeThreadSession("t9");

    expect(turn.retried).toEqual(["closed t9"]);
  });
});

describe("sleepUnlessAborted", () => {
  it("ends when the time is up, or at once when the signal aborts", async () => {
    vi.useFakeTimers();
    try {
      const done = vi.fn();
      const controller = new AbortController();
      void sleepUnlessAborted(1_000).then(() => done("slept"));
      void sleepUnlessAborted(60_000, controller.signal).then(() => done("aborted"));

      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(done.mock.calls).toEqual([["aborted"]]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done.mock.calls).toEqual([["aborted"], ["slept"]]);
    } finally {
      vi.useRealTimers();
    }
  });
});
