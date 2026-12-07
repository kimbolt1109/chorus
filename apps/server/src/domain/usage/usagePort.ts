import type { RpcParams, UsageHistory } from "@chorus/core";

export interface UsageHistoryPort {
  /** Turns settled inside the requested range, aggregated per model and per day. */
  getHistory(params: RpcParams<"usage.history">): UsageHistory;
  /** Drops records older than `preferences.usageRetentionDays`; returns how many were deleted. */
  pruneExpired(): number;
}
