import { sleepUnlessAborted, type Sleep } from "./transientRetry.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** An outage mostly ends within minutes or lasts an hour or two; a longer one is rare. */
const FIRST_WAITS_MS = [10_000, MINUTE_MS];
const STEADY_WAIT_MS = 5 * MINUTE_MS;
const STEADY_UNTIL_MS = 2 * HOUR_MS;
const SLOW_WAIT_MS = 15 * MINUTE_MS;
const GIVE_UP_AFTER_MS = 8 * HOUR_MS;
/** The part of a wait it may be longer or shorter by, so that not everybody comes back at once. */
const JITTER = 0.2;

/** From this many failed tries on, the waits are long. */
export const LONG_WAIT_TRIES = FIRST_WAITS_MS.length;

/**
 * How long to wait before the next try, or null when it is time to give up. `sinceFirstMs` counts
 * from the first failure; `random` is between 0 and 1.
 */
export function nextWaitMs(tries: number, sinceFirstMs: number, random: number): number | null {
  const wait =
    FIRST_WAITS_MS[tries] ?? (sinceFirstMs < STEADY_UNTIL_MS ? STEADY_WAIT_MS : SLOW_WAIT_MS);
  if (sinceFirstMs + wait > GIVE_UP_AFTER_MS) return null;
  return wait * (1 + JITTER * (2 * random - 1));
}

export interface OutageWait {
  profileId: string;
  /** Failed tries since the first failure. */
  tries: number;
  /** Tells one outage of the account from the next. */
  since: number;
  nextTryAt: number;
}

export interface OutageWaiter {
  threadId: string;
  signal?: AbortSignal;
  /** Whether it could try at once. */
  canTry: () => boolean;
  /** Told of every wait it is in line for. */
  onWait: (wait: OutageWait) => void;
}

/** `stop`: the outage lasted too long, or nobody wants this turn any more. */
export type OutageAnswer = "try" | "stop";

interface Series {
  since: number;
  waitedMs: number;
  tries: number;
  nextTryAt: number;
  line: Map<OutageWaiter, (answer: OutageAnswer) => void>;
  /** The one that tries now; the rest wait for what comes of it. */
  trying: OutageWaiter | null;
  timer: AbortController;
}

export interface ProviderOutagesOptions {
  sleep?: Sleep;
  now?: () => number;
  random?: () => number;
  /** The account answers again, or nobody waits for it any longer. */
  onEnd?: (profileId: string) => void;
}

/**
 * The accounts whose provider does not answer. All turns that failed on one account wait in one
 * line, and at each try the first of them runs. When it gets through, the others go on too.
 */
export class ProviderOutages {
  private readonly series = new Map<string, Series>();
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly options: ProviderOutagesOptions = {}) {
    this.sleep = options.sleep ?? sleepUnlessAborted;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  /** Whether a try on this account failed after its first failure, and none got through since. */
  isOut(profileId: string): boolean {
    return (this.series.get(profileId)?.tries ?? 0) > 0;
  }

  unreachable(): string[] {
    return [...this.series.keys()].filter((profileId) => this.isOut(profileId));
  }

  /** Puts a failed turn in the account's line; resolves when it is to try, or to stop. */
  waitForTry(profileId: string, waiter: OutageWaiter): Promise<OutageAnswer> {
    if (waiter.signal?.aborted === true) return Promise.resolve("stop");
    return new Promise((resolve) => {
      const onAbort = () => answer("stop");
      const answer = (given: OutageAnswer) => {
        waiter.signal?.removeEventListener("abort", onAbort);
        this.series.get(profileId)?.line.delete(waiter);
        resolve(given);
      };
      waiter.signal?.addEventListener("abort", onAbort, { once: true });
      const existing = this.series.get(profileId);
      if (existing !== undefined) {
        existing.line.set(waiter, answer);
        waiter.onWait(waitOf(profileId, existing));
        return;
      }
      const now = this.now();
      const series: Series = {
        since: now,
        waitedMs: 0,
        tries: 0,
        nextTryAt: now,
        line: new Map([[waiter, answer]]),
        trying: null,
        timer: new AbortController(),
      };
      this.series.set(profileId, series);
      this.schedule(profileId, series);
    });
  }

  /**
   * What came of a try: `answered` when the provider did anything but fail to answer, `unknown` when
   * the turn was stopped. Says whether the turn may wait for another one.
   */
  tried(profileId: string, waiter: OutageWaiter, came: "answered" | "out" | "unknown"): boolean {
    const series = this.series.get(profileId);
    if (series === undefined) return true;
    if (came === "answered") {
      this.end(profileId, series, "try");
      return true;
    }
    if (series.trying !== waiter) return true;
    series.trying = null;
    if (came === "unknown") {
      this.letOneTry(profileId, series);
      return true;
    }
    series.tries += 1;
    return this.schedule(profileId, series);
  }

  /** Takes these threads out of line: the owner wants their tasks for something else. */
  giveUp(threadIds: readonly string[]): void {
    for (const { line } of this.series.values()) {
      for (const [waiter, answer] of [...line]) {
        if (threadIds.includes(waiter.threadId)) answer("stop");
      }
    }
  }

  private schedule(profileId: string, series: Series): boolean {
    const sinceFirst = Math.max(this.now() - series.since, series.waitedMs);
    const wait = nextWaitMs(series.tries, sinceFirst, this.random());
    if (wait === null) {
      this.end(profileId, series, "stop");
      return false;
    }
    series.waitedMs += wait;
    series.nextTryAt = this.now() + wait;
    for (const waiter of series.line.keys()) waiter.onWait(waitOf(profileId, series));
    void this.sleep(wait, series.timer.signal).then(() => this.letOneTry(profileId, series));
    return true;
  }

  private letOneTry(profileId: string, series: Series): void {
    if (this.series.get(profileId) !== series || series.trying !== null) return;
    const line = [...series.line.keys()];
    const next = line.find((waiter) => waiter.canTry()) ?? line[0];
    if (next === undefined) {
      this.end(profileId, series, "stop");
      return;
    }
    series.trying = next;
    series.line.get(next)?.("try");
  }

  private end(profileId: string, series: Series, answer: OutageAnswer): void {
    this.series.delete(profileId);
    series.timer.abort();
    for (const resolve of series.line.values()) resolve(answer);
    this.options.onEnd?.(profileId);
  }
}

function waitOf(profileId: string, { tries, since, nextTryAt }: Series): OutageWait {
  return { profileId, tries, since, nextTryAt };
}
