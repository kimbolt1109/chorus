import type { PerformanceProfile } from "@chorus/core";

/** How long a thread's provider session stays open after its last activity, by profile. */
export const IDLE_SESSION_CLOSE_MS: Record<PerformanceProfile, number> = {
  performance: 30 * 60_000,
  balanced: 10 * 60_000,
  battery: 5 * 60_000,
};

export interface SessionRestFacts {
  hasSession: boolean;
  busy: boolean;
  backgroundPending: number;
  canResume: boolean;
}

/**
 * A session may be put to rest (its process closed, to resume on the next message) only when it
 * exists, no turn or queue is using it, no background work is pending, and the tool can resume
 * it from its stored native session id.
 */
export function canRest(facts: SessionRestFacts): boolean {
  return facts.hasSession && !facts.busy && facts.backgroundPending === 0 && facts.canResume;
}

/** True when a session has been quiet for at least `idleMs` and may be put to rest. */
export function isIdleSessionDue(
  facts: SessionRestFacts & { lastActivityMs: number },
  nowMs: number,
  idleMs: number,
): boolean {
  return canRest(facts) && nowMs - facts.lastActivityMs >= idleMs;
}
