import type { Failure } from "@chorus/core";

import type { TeamTurnOutcome, ThreadServicePort, TurnSeat } from "@/domain/threads/threadPorts.js";

import {
  LONG_WAIT_TRIES,
  type OutageWait,
  type OutageWaiter,
  type ProviderOutages,
} from "./providerOutages.js";
import { overrideTeamTurns } from "./teamTurnOverride.js";
import { isCrash, isOutage } from "./transientRetry.js";

/** Sent instead of the whole message once the conversation holds it. */
export const TRY_AGAIN =
  "The provider did not answer. Try again and continue with my last message.";

export interface OutageRetryHooks {
  profileOf: (threadId: string) => string | null;
  now?: () => number;
  /** A turn failed for the first time and is tried again in a moment. */
  onFirstWait?: (threadId: string, failure: Failure) => void;
  /** A turn waits long, once for each try that is still to come. */
  onLongWait?: (threadId: string, wait: OutageWait, failure: Failure | null) => void;
  /** A turn that waited long is over, with an answer or without. */
  onOver?: (threadId: string, outcome: Pick<TeamTurnOutcome, "status">) => void;
}

/**
 * The same thread service, except that a team turn whose provider does not answer waits in the
 * account's line and is tried again, for hours if need be. One whose agent stops by itself is tried
 * a few times more and holds up nobody. From the second wait on the agent gives up its place and
 * rests.
 */
export function waitOutOutages(
  threads: ThreadServicePort,
  outages: ProviderOutages,
  hooks: OutageRetryHooks,
): ThreadServicePort {
  const now = hooks.now ?? Date.now;
  return overrideTeamTurns(threads, async (threadId, input, options) => {
    const profileId = hooks.profileOf(threadId);
    if (profileId === null || options?.isAwaited === true) {
      return threads.runTeamTurn(threadId, input, options);
    }
    const signal = options?.signal;
    const place = new Place(threads, threadId, options?.seat);
    let last: TeamTurnOutcome | null = null;
    let tries = 0;
    let isHeld = false;
    let isTold = false;
    let hasCrashed = false;
    const waiter: OutageWaiter = {
      threadId,
      signal,
      canTry: () => place.isFree(),
      onWait: (wait) => {
        if (wait.tries === 0 && last?.failure) hooks.onFirstWait?.(threadId, last.failure);
        if (wait.tries > 0) place.leave();
        if (wait.tries < LONG_WAIT_TRIES) return;
        isTold = true;
        hooks.onLongWait?.(threadId, wait, last?.failure ?? null);
      },
    };
    const over = (outcome: TeamTurnOutcome): TeamTurnOutcome => {
      if (isTold) hooks.onOver?.(threadId, outcome);
      return outcome;
    };
    const runTurn = async (message: typeof input): Promise<TeamTurnOutcome> => {
      try {
        return await threads.runTeamTurn(threadId, message, options);
      } catch (error) {
        if (isTold) hooks.onOver?.(threadId, { status: "failed" });
        throw error;
      }
    };

    for (;;) {
      if (last !== null || outages.isOut(profileId)) {
        const answer = hasCrashed
          ? await outages.waitAfterCrash(profileId, waiter)
          : await outages.waitForTry(profileId, waiter);
        if (answer === "stop") {
          place.takeNow();
          return over(last ?? (await runTurn(input)));
        }
        await place.take(signal);
      }
      const isShort = tries > 1 && isHeld;
      const message = isShort ? { text: TRY_AGAIN, attachments: [] } : input;
      try {
        last = await runTurn(message);
      } catch (error) {
        outages.tried(profileId, waiter, "unknown");
        throw error;
      }
      tries += 1;
      hasCrashed = isCrash(last, now());
      if (hasCrashed || last.status === "interrupted") {
        outages.tried(profileId, waiter, "unknown");
        if (hasCrashed) continue;
        return over(last);
      }
      if (!isOutage(last, now())) {
        outages.tried(profileId, waiter, "answered");
        return over(last);
      }
      isHeld ||= last.failure?.class === "provider_error";
      if (!outages.tried(profileId, waiter, "out")) return over(last);
    }
  });
}

/** The place one agent holds among those of its run, which it gives up and takes again. */
class Place {
  private isLeft = false;

  constructor(
    private readonly threads: ThreadServicePort,
    private readonly threadId: string,
    private readonly seat: TurnSeat | undefined,
  ) {}

  isFree(): boolean {
    return !this.isLeft || this.seat === undefined || this.seat.isFree();
  }

  leave(): void {
    if (this.isLeft) return;
    this.isLeft = true;
    this.seat?.leave();
    void this.threads.restThreadSession(this.threadId).catch(() => undefined);
  }

  async take(signal?: AbortSignal): Promise<void> {
    if (!this.isLeft) return;
    this.isLeft = false;
    await this.seat?.take(signal);
  }

  /** For a turn that is over: what its caller still does belongs to the place it had. */
  takeNow(): void {
    void this.take(AbortSignal.abort());
  }
}
