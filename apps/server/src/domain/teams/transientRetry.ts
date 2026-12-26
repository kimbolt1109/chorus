import type { Failure } from "@chorus/core";

import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

/** The wait before a failed turn is tried again, for an overloaded or unreachable provider. */
export const RETRY_BACKOFF_MS = 10_000;

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface TransientRetryOptions {
  sleep?: Sleep;
  now?: () => number;
  /** Told before the second try, so the run can say why it is waiting. */
  onRetry?: (threadId: string, failure: Failure) => void;
}

/** Waits `ms`, or less when the signal aborts. */
export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener("abort", done);
  });
}

/**
 * The same thread service, except that a team turn which fails with a retryable provider error is
 * run once more after a backoff. A cancelled run is left alone.
 */
export function retryTransientTurns(
  threads: ThreadServicePort,
  options: TransientRetryOptions = {},
): ThreadServicePort {
  const { sleep = sleepUnlessAborted, now = Date.now, onRetry } = options;
  const runTeamTurn: ThreadServicePort["runTeamTurn"] = async (threadId, input, turnOptions) => {
    const first = await threads.runTeamTurn(threadId, input, turnOptions);
    const signal = turnOptions?.signal;
    const cancelled = () => signal?.aborted === true;
    const failure = passingFailure(first, now());
    if (failure === null || cancelled()) return first;
    onRetry?.(threadId, failure);
    await sleep(RETRY_BACKOFF_MS, signal);
    if (cancelled()) return first;
    return threads.runTeamTurn(threadId, input, turnOptions);
  };
  return new Proxy(threads, {
    get(target, property) {
      if (property === "runTeamTurn") return runTeamTurn;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
}

/** The failure worth a second try: marked retryable, and not a limit that outlasts the backoff. */
function passingFailure(outcome: TeamTurnOutcome, now: number): Failure | null {
  const { status, failure } = outcome;
  if (status !== "failed" || failure === null || !failure.retryable) return null;
  const { resetsAt } = failure;
  if (resetsAt !== undefined && resetsAt !== null) {
    if (Date.parse(resetsAt) > now + RETRY_BACKOFF_MS) return null;
  }
  return failure;
}
