import type { Logger } from "@/lib/logger.js";

import { canRest, type SessionRestFacts } from "./idleSession.js";

/** How long a session has to be quiet before short memory may put it to rest. */
export const EARLY_REST_QUIET_MS = 2 * 60_000;
/** The next message to a rested session takes seconds longer, so a thread pays that seldom. */
export const EARLY_REST_PAUSE_MS = 10 * 60_000;

export interface EarlyRestFacts extends SessionRestFacts {
  threadId: string;
  lastActivityMs: number;
  /** A question or an approval waits for the owner. */
  hasOpenRequest: boolean;
  /** The owner allowed something for the rest of this session, which a resumed one would ask again. */
  hasStandingApproval: boolean;
}

export interface EarlyRestDeps {
  sessions: () => EarlyRestFacts[];
  rest: (threadId: string) => Promise<boolean>;
  nowMs: () => number;
  logger: Logger;
}

/** Puts quiet sessions to rest before their time is up, because the PC is short of memory. */
export class EarlyRest {
  private readonly restedAt = new Map<string, number>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: EarlyRestDeps) {}

  /**
   * Rests one quiet session after another, the longest quiet first, until `isEnough` says so or
   * none is left. `isEnough` is asked before each, so it should look at free memory afresh.
   * Two callers take turns; returns the threads put to rest.
   */
  restUntil(isEnough: () => boolean, reason: string): Promise<string[]> {
    const turn = this.last.then(() => this.restOneByOne(isEnough, reason));
    this.last = turn.catch(() => undefined);
    return turn;
  }

  private async restOneByOne(isEnough: () => boolean, reason: string): Promise<string[]> {
    const rested: string[] = [];
    const tried = new Set<string>();
    while (!isEnough()) {
      const next = this.longestQuiet(tried);
      if (next === undefined) break;
      tried.add(next.threadId);
      const quietMs = this.deps.nowMs() - next.lastActivityMs;
      if (!(await this.deps.rest(next.threadId))) continue;
      this.restedAt.set(next.threadId, this.deps.nowMs());
      rested.push(next.threadId);
      this.deps.logger.info("put a quiet session to rest early", {
        threadId: next.threadId,
        quietMs,
        reason,
      });
    }
    return rested;
  }

  private longestQuiet(tried: ReadonlySet<string>): EarlyRestFacts | undefined {
    const nowMs = this.deps.nowMs();
    for (const [threadId, atMs] of this.restedAt) {
      if (nowMs - atMs >= EARLY_REST_PAUSE_MS) this.restedAt.delete(threadId);
    }
    return this.deps
      .sessions()
      .filter(
        (facts) =>
          canRest(facts) &&
          !facts.hasOpenRequest &&
          !facts.hasStandingApproval &&
          nowMs - facts.lastActivityMs >= EARLY_REST_QUIET_MS &&
          !this.restedAt.has(facts.threadId) &&
          !tried.has(facts.threadId),
      )
      .sort((left, right) => left.lastActivityMs - right.lastActivityMs)[0];
  }
}
