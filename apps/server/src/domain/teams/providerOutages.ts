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

/** Waiting seldom mends a program that stops, so it gets half an hour and not a night. */
const CRASH_WAITS_MS = [...FIRST_WAITS_MS, 5 * MINUTE_MS, 10 * MINUTE_MS, 15 * MINUTE_MS];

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
  return jittered(wait, random);
}

/** The same for a turn whose agent has stopped by itself `crashes` times before. */
export function nextCrashWaitMs(crashes: number, random: number): number | null {
  const wait = CRASH_WAITS_MS[crashes];
  return wait === undefined ? null : jittered(wait, random);
}

function jittered(wait: number, random: number): number {
  return wait * (1 + JITTER * (2 * random - 1));
}

export interface OutageWait {
  profileId: string;
  /** Failed tries since the first failure. */
  tries: number;
  /** Tells one outage of the account from the next. */
  since: number;
  nextTryAt: number;
  /** The account answers others, so only this turn waits, for as long as it alone has failed. */
  isAlone: boolean;
  /** The agent stopped by itself. It waits alone, and nothing is known about the account. */
  hasCrashed?: true;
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

/** How long and how often somebody has tried without an answer. */
interface Count {
  since: number;
  waitedMs: number;
  tries: number;
}

interface TurnCount extends Count {
  /** How many turns the account had answered when this one first failed. */
  answersBefore: number;
}

interface Series extends Count {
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
 * line, and at each try the first of them runs. When it gets through, the others go on too. One
 * that then fails again is no sign of an outage: it waits by itself and holds up nobody, as does one
 * whose agent stops by itself.
 */
export class ProviderOutages {
  private readonly series = new Map<string, Series>();
  private readonly counts = new WeakMap<OutageWaiter, TurnCount>();
  private readonly crashes = new WeakMap<OutageWaiter, Count>();
  private readonly answers = new Map<string, number>();
  private readonly alone = new Map<OutageWaiter, (answer: OutageAnswer) => void>();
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

  /** Lets a turn wait, mostly in the account's line; resolves when it is to try, or to stop. */
  waitForTry(profileId: string, waiter: OutageWaiter): Promise<OutageAnswer> {
    if (waiter.signal?.aborted === true) return Promise.resolve("stop");
    const count = this.counts.get(waiter);
    if (count !== undefined && this.answersOf(profileId) > count.answersBefore) {
      const ms = this.nextWait(count);
      return this.waitAlone(waiter, ms, { ...waitOf(profileId, count), isAlone: true });
    }
    const existing = this.series.get(profileId);
    const isFirstTry = count === undefined;
    if (existing?.line.size === 0 && existing.trying === null && isFirstTry) {
      existing.trying = waiter;
      return Promise.resolve("try");
    }
    return new Promise((resolve) => {
      const answer = answerOnce(waiter, resolve, () =>
        this.series.get(profileId)?.line.delete(waiter),
      );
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

  /** Lets a turn wait whose agent stopped by itself; resolves when it is to try, or to stop. */
  waitAfterCrash(profileId: string, waiter: OutageWaiter): Promise<OutageAnswer> {
    if (waiter.signal?.aborted === true) return Promise.resolve("stop");
    const count = this.crashes.get(waiter) ?? { since: this.now(), waitedMs: 0, tries: 0 };
    this.crashes.set(waiter, { ...count, tries: count.tries + 1 });
    const ms = nextCrashWaitMs(count.tries, this.random());
    return this.waitAlone(waiter, ms, { ...waitOf(profileId, count), hasCrashed: true });
  }

  /**
   * What came of a try: `answered` when the provider did anything but fail to answer, `unknown` when
   * the turn was stopped or its agent stopped by itself. Says whether the turn may wait for another
   * one.
   */
  tried(profileId: string, waiter: OutageWaiter, came: "answered" | "out" | "unknown"): boolean {
    if (came === "out") this.countFailure(profileId, waiter);
    if (came === "answered") this.answers.set(profileId, this.answersOf(profileId) + 1);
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

  /** Whether a turn of this thread waits now. One that has begun its next try does not. */
  isWaiting(threadId: string): boolean {
    return this.waiting().some(([waiter]) => waiter.threadId === threadId);
  }

  /** Lets these threads wait no longer: the owner wants their tasks for something else. */
  giveUp(threadIds: readonly string[]): void {
    for (const [waiter, answer] of this.waiting()) {
      if (threadIds.includes(waiter.threadId)) answer("stop");
    }
  }

  private waiting(): Array<[OutageWaiter, (answer: OutageAnswer) => void]> {
    const lines = [this.alone, ...[...this.series.values()].map(({ line }) => line)];
    return lines.flatMap((line) => [...line]);
  }

  private answersOf(profileId: string): number {
    return this.answers.get(profileId) ?? 0;
  }

  private countFailure(profileId: string, waiter: OutageWaiter): void {
    const count = this.counts.get(waiter);
    if (count !== undefined) {
      count.tries += 1;
      return;
    }
    const answersBefore = this.answersOf(profileId);
    this.counts.set(waiter, { since: this.now(), waitedMs: 0, tries: 0, answersBefore });
  }

  private waitAlone(
    waiter: OutageWaiter,
    ms: number | null,
    wait: OutageWait,
  ): Promise<OutageAnswer> {
    if (ms === null) return Promise.resolve("stop");
    return new Promise((resolve) => {
      const timer = new AbortController();
      const answer = answerOnce(waiter, resolve, () => {
        this.alone.delete(waiter);
        timer.abort();
      });
      this.alone.set(waiter, answer);
      waiter.onWait({ ...wait, nextTryAt: this.now() + ms });
      void this.sleep(ms, timer.signal).then(() => answer("try"));
    });
  }

  private nextWait(count: Count): number | null {
    const sinceFirst = Math.max(this.now() - count.since, count.waitedMs);
    const wait = nextWaitMs(count.tries, sinceFirst, this.random());
    count.waitedMs += wait ?? 0;
    return wait;
  }

  private schedule(profileId: string, series: Series): boolean {
    const wait = this.nextWait(series);
    if (wait === null) {
      this.end(profileId, series, "stop");
      return false;
    }
    series.nextTryAt = this.now() + wait;
    for (const waiter of series.line.keys()) waiter.onWait(waitOf(profileId, series));
    // A turn that begins now can have tried before the wait was over.
    series.timer.abort();
    const timer = new AbortController();
    series.timer = timer;
    void this.sleep(wait, timer.signal).then(() => {
      if (!timer.signal.aborted) this.letOneTry(profileId, series);
    });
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

function waitOf(
  profileId: string,
  { tries, since, nextTryAt = since }: Count & { nextTryAt?: number },
): OutageWait {
  return { profileId, tries, since, nextTryAt, isAlone: false };
}

/** Answers the waiter the first time it is asked to, or with `stop` when its turn is cancelled. */
function answerOnce(
  waiter: OutageWaiter,
  resolve: (answer: OutageAnswer) => void,
  onAnswer: () => void,
): (answer: OutageAnswer) => void {
  const answer = (given: OutageAnswer) => {
    waiter.signal?.removeEventListener("abort", onAbort);
    onAnswer();
    resolve(given);
  };
  const onAbort = () => answer("stop");
  waiter.signal?.addEventListener("abort", onAbort, { once: true });
  return answer;
}
