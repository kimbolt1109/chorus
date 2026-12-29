import type { Failure } from "@chorus/core";

import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { overrideTeamTurns } from "./teamTurnOverride.js";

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

/** The wait before a failed git step is tried again. */
export const STEP_RETRY_MS = 1_000;

export interface StepRetryOptions {
  sleep?: Sleep;
  /** Aborted, the first failure stands. */
  signal?: AbortSignal;
  onRetry?: (error: unknown) => void;
}

/** Runs `step`, and once more a moment later when it fails, as git does while a file is in use. */
export function tryTwice<T>(step: () => Promise<T>, options?: StepRetryOptions): Promise<T> {
  return tryAgain(step, [STEP_RETRY_MS], options);
}

/** Runs `step`, and again after each of the `pauses`, in milliseconds, for as long as it fails. */
export async function tryAgain<T>(
  step: () => Promise<T>,
  pauses: readonly number[],
  { sleep = sleepUnlessAborted, signal, onRetry }: StepRetryOptions = {},
): Promise<T> {
  for (const pause of pauses) {
    try {
      return await step();
    } catch (error) {
      if (isAborted(signal)) throw error;
      onRetry?.(error);
      await sleep(pause, signal);
      if (isAborted(signal)) throw error;
    }
  }
  return step();
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * The same thread service, except that a team turn which fails with a retryable provider error is
 * run once more after a backoff. A cancelled run is left alone, and so are a provider that does not
 * answer and an agent that stopped: `waitOutOutages` tries for longer, unless somebody waits for the
 * turn.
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
    const isLeft = isOutage(first, now()) || isCrash(first, now());
    if (turnOptions?.isAwaited !== true && isLeft) return first;
    onRetry?.(threadId, failure);
    await sleep(RETRY_BACKOFF_MS, signal);
    if (cancelled()) return first;
    return threads.runTeamTurn(threadId, input, turnOptions);
  };
  return overrideTeamTurns(threads, runTeamTurn);
}

/** Whether the provider did not answer, which may take hours and is no fault of the turn. */
export function isOutage(outcome: TeamTurnOutcome, now: number): boolean {
  return passingFailure(outcome, now)?.outage === true;
}

/**
 * Whether the agent's program stopped, or Uriel lost touch with it. That can be this agent's own
 * trouble, so it says nothing about the account.
 */
export function isCrash(outcome: TeamTurnOutcome, now: number): boolean {
  const failure = passingFailure(outcome, now);
  return failure?.class === "transport_error" && failure.outage !== true;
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
