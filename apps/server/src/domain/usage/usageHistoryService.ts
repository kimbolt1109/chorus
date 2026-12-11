import {
  type Preferences,
  type RpcParams,
  type UsageBreakdownRow,
  type UsageDayBucket,
  type UsageHistory,
  type UsageRange,
} from "@chorus/core";

import type { Store, UsageRecord } from "@/domain/persistence/store.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { estimateCostUsd, priceForModel } from "./modelPricing.js";
import type { UsageHistoryPort } from "./usagePort.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const RANGE_MS: Record<UsageRange, number> = {
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
  "30d": 30 * DAY_MS,
  "90d": 90 * DAY_MS,
};

export interface UsageHistoryServiceDeps {
  store: Store;
  preferences: () => Preferences;
  clock: () => string;
  logger?: Logger;
}

/** Reads the settled-turn usage records and reports them as tokens, cache hit rate and cost. */
export class UsageHistoryService implements UsageHistoryPort {
  private pruneTimer: NodeJS.Timeout | null = null;
  private readonly logger: Logger;

  constructor(private readonly deps: UsageHistoryServiceDeps) {
    this.logger = deps.logger ?? getLogger("usage.history");
  }

  getHistory(params: RpcParams<"usage.history">): UsageHistory {
    const sinceIso = this.sinceIso(params.range);
    const records = this.deps.store.listUsageRecords(sinceIso);
    return aggregate(params.range, records, this.deps.preferences().customPrices);
  }

  pruneExpired(): number {
    const { store, preferences, clock } = this.deps;
    const cutoff = new Date(
      Date.parse(clock()) - preferences().usageRetentionDays * DAY_MS,
    ).toISOString();
    return store.transaction((tx) => tx.pruneUsageRecords(cutoff));
  }

  startTimers(intervalMs = DAY_MS): void {
    this.stopTimers();
    this.pruneTimer = setInterval(() => {
      try {
        this.pruneExpired();
      } catch (error: unknown) {
        this.logger.warn("usage prune failed", { error });
      }
    }, intervalMs);
    this.pruneTimer.unref();
  }

  stopTimers(): void {
    if (this.pruneTimer === null) return;
    clearInterval(this.pruneTimer);
    this.pruneTimer = null;
  }

  private sinceIso(range: UsageRange): string {
    const now = Date.parse(this.deps.clock());
    return new Date(now - RANGE_MS[range]).toISOString();
  }
}

/** Pure so the aggregation is testable without a database. */
function aggregate(
  range: UsageRange,
  records: readonly UsageRecord[],
  customPrices: Preferences["customPrices"],
): UsageHistory {
  const models = new Map<string, UsageBreakdownRow>();
  const days = new Map<string, UsageDayBucket>();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedInputTokens = 0;
  let estimatedCostUsd = 0;

  for (const record of records) {
    const cost = estimateCostUsd(
      record,
      priceForModel(record.model, record.providerKind, customPrices, record.inputTokens),
    );
    totalInputTokens += record.inputTokens;
    totalOutputTokens += record.outputTokens;
    totalCachedInputTokens += record.cachedInputTokens;
    estimatedCostUsd += cost;

    const modelKey = `${record.profileId}\u0000${record.providerKind}\u0000${record.model}`;
    const row = models.get(modelKey) ?? {
      profileId: record.profileId,
      providerKind: record.providerKind,
      model: record.model,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      estimatedCostUsd: 0,
    };
    models.set(modelKey, {
      ...row,
      turns: row.turns + 1,
      inputTokens: row.inputTokens + record.inputTokens,
      outputTokens: row.outputTokens + record.outputTokens,
      cachedInputTokens: row.cachedInputTokens + record.cachedInputTokens,
      estimatedCostUsd: row.estimatedCostUsd + cost,
    });

    const day = record.recordedAt.slice(0, 10);
    const bucket = days.get(day) ?? {
      day,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      estimatedCostUsd: 0,
    };
    days.set(day, {
      ...bucket,
      turns: bucket.turns + 1,
      inputTokens: bucket.inputTokens + record.inputTokens,
      outputTokens: bucket.outputTokens + record.outputTokens,
      cachedInputTokens: bucket.cachedInputTokens + record.cachedInputTokens,
      estimatedCostUsd: bucket.estimatedCostUsd + cost,
    });
  }

  return {
    range,
    totalTurns: records.length,
    totalInputTokens,
    totalOutputTokens,
    totalCachedInputTokens,
    cacheHitRate:
      totalInputTokens > 0
        ? Math.min(1, totalCachedInputTokens / totalInputTokens)
        : totalCachedInputTokens > 0
          ? 1
          : 0,
    estimatedCostUsd,
    byModel: [...models.values()].sort(
      (left, right) =>
        right.estimatedCostUsd - left.estimatedCostUsd ||
        left.model.localeCompare(right.model) ||
        left.profileId.localeCompare(right.profileId),
    ),
    byDay: [...days.values()].sort((left, right) => left.day.localeCompare(right.day)),
  };
}
