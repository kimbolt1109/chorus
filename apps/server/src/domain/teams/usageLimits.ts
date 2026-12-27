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

/** A provider can refuse before its window reads as full, so the fullest are looked at first. */
const FULL_PERCENTS = [100, 90];

export interface UsageLimitsDeps {
  providers: Pick<ProviderRegistryPort, "getEntry" | "refreshQuota">;
  now: () => number;
}

/** The usage limits that turns ran into, which the quota read so far may not show. */
export class UsageLimits {
  private hits: Array<LimitHit & { lastsUntil: number }> = [];

  constructor(private readonly deps: UsageLimitsDeps) {}

  known(): LimitHit[] {
    const now = this.deps.now();
    this.hits = this.hits.filter(({ lastsUntil }) => lastsUntil > now);
    return this.hits.map(({ profileId, model, until }) => ({ profileId, model, until }));
  }

  /** Remembers that a model of the account gives no more turns, and until when if that is known. */
  async add(account: { profileId: string; model: string }, failure: Failure): Promise<void> {
    const until = await this.endOf(account, failure);
    this.hits.push({ ...account, until, lastsUntil: until ?? this.deps.now() + UNKNOWN_LASTS_MS });
  }

  /** The owner wants the account tried again, although nobody knows when its limit ends. */
  forgetUnknown(): void {
    this.hits = this.hits.filter(({ until }) => until !== null);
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
    for (const usageCutoffPercent of FULL_PERCENTS) {
      const options = { usageCutoffPercent };
      const routing = buildRoutingContext({ entries: [entry], options, now: now() });
      const room = roomOf({ profileId, model }, routing);
      if (room?.state === "closed") return room.opensAt;
    }
    return null;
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
