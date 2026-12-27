import { roomOf, type Failure, type LimitHit, type Thread } from "@chorus/core";

import type { ProviderRegistryPort } from "@/domain/providers/providerPorts.js";
import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { buildRoutingContext } from "./teamPersistence.js";
import { overrideTeamTurns } from "./teamTurnOverride.js";
import { RETRY_BACKOFF_MS } from "./transientRetry.js";

/** A limit whose end nobody knows is taken to last this long, unless its owner says otherwise. */
const UNKNOWN_LASTS_MS = 60 * 60_000;

/** A turn that went on for so long got somewhere, whatever ended it. */
const WORKED_MS = 60_000;

/**
 * From here on a window may be what the provider refuses for. It may also just have had too many
 * requests for some seconds, so only a window at 100% is waited for to its end.
 */
const NEARLY_FULL_PERCENT = 90;

/** A window's reset is not read to the same second each time. */
const SAME_RESET_MS = 5 * 60_000;

export interface UsageLimitsDeps {
  providers: Pick<ProviderRegistryPort, "getEntry" | "refreshQuota">;
  now: () => number;
}

interface Hit extends LimitHit {
  lastsUntil: number;
  /** The windows that have read as full up to the end of this limit. */
  fullWindows: Set<string>;
}

/** The usage limits that turns ran into, which the quota read so far may not show. */
export class UsageLimits {
  private hits: Hit[] = [];

  constructor(private readonly deps: UsageLimitsDeps) {}

  known(): LimitHit[] {
    const now = this.deps.now();
    this.hits = this.hits.filter((hit) => hit.lastsUntil > now && !this.isLifted(hit));
    return this.hits.map(({ profileId, model, until }) => ({ profileId, model, until }));
  }

  /** Remembers that a model of the account gives no more turns, and until when if that is known. */
  async add(account: { profileId: string; model: string }, failure: Failure): Promise<void> {
    const until = await this.endOf(account, failure);
    const lastsUntil = until ?? this.deps.now() + UNKNOWN_LASTS_MS;
    this.hits.push({ ...account, until, lastsUntil, fullWindows: new Set() });
  }

  /** The owner wants these accounts tried again, and no account kept shut without a known end. */
  forget(profileIds: readonly string[]): void {
    this.hits = this.hits.filter(
      ({ until, profileId }) => until !== null && !profileIds.includes(profileId),
    );
  }

  /**
   * Whether the provider has given quota back before the end it named. A reading with room is no
   * proof by itself: it may be old, or the limit may be one that the provider does not list.
   */
  private isLifted({ profileId, until, fullWindows }: Hit): boolean {
    const windows = this.deps.providers.getEntry(profileId)?.quota?.windows ?? [];
    for (const { id, usedPercent, resetsAt } of windows) {
      if (until === null || resetsAt === null || usedPercent < NEARLY_FULL_PERCENT) continue;
      if (Math.abs(Date.parse(resetsAt) - until) <= SAME_RESET_MS) fullWindows.add(id);
    }
    const seen = windows.filter(({ id }) => fullWindows.has(id));
    return seen.length > 0 && seen.every(({ usedPercent }) => usedPercent < NEARLY_FULL_PERCENT);
  }

  /** The provider may not say when its limit ends; then the account's quota is read. */
  private async endOf(
    { profileId, model }: { profileId: string; model: string },
    { resetsAt }: Failure,
  ): Promise<number | null> {
    const { providers, now } = this.deps;
    const given = resetsAt == null ? NaN : Date.parse(resetsAt);
    if (given > now()) return given;
    const entry = await providers.refreshQuota(profileId).catch(() => null);
    if (entry === null) return null;
    const opening = (usageCutoffPercent: number) => {
      const options = { usageCutoffPercent };
      const routing = buildRoutingContext({ entries: [entry], options, now: now() });
      const room = roomOf({ profileId, model }, routing);
      return room?.state === "closed" ? room : null;
    };
    const spent = opening(100);
    if (spent !== null) return spent.opensAt;
    const opensAt = opening(NEARLY_FULL_PERCENT)?.opensAt ?? null;
    return opensAt === null ? null : Math.min(opensAt, now() + UNKNOWN_LASTS_MS);
  }
}

export interface LimitNoteHooks {
  threadOf: (threadId: string) => Thread | null;
  now: () => number;
  /** A turn got somewhere: it was answered, or worked for a while before it failed. */
  onWorked: (thread: Thread) => void;
}

/**
 * The same thread service, except that a usage limit a team turn runs into is remembered. Its
 * failure is then always of the class `usage_limit`, also when it only names a later time.
 */
export function noteUsageLimits(
  threads: ThreadServicePort,
  limits: UsageLimits,
  { threadOf, now, onWorked }: LimitNoteHooks,
): ThreadServicePort {
  return overrideTeamTurns(threads, async (threadId, input, options) => {
    const startedAt = now();
    const outcome = await threads.runTeamTurn(threadId, input, options);
    const thread = threadOf(threadId);
    if (thread === null) return outcome;
    if (outcome.status === "completed" || now() - startedAt >= WORKED_MS) onWorked(thread);
    if (!endsInLimit(outcome, now())) return outcome;
    await limits.add({ profileId: thread.profileId, model: thread.model.model }, outcome.failure);
    return { ...outcome, failure: { ...outcome.failure, class: "usage_limit" } };
  });
}

function endsInLimit(
  outcome: TeamTurnOutcome,
  now: number,
): outcome is TeamTurnOutcome & { failure: Failure } {
  const { status, failure } = outcome;
  if (status !== "failed" || failure === null) return false;
  if (failure.class === "usage_limit") return true;
  return failure.resetsAt !== undefined && Date.parse(failure.resetsAt) > now + RETRY_BACKOFF_MS;
}
