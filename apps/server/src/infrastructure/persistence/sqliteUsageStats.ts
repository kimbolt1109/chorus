import type { DbStats, UsageRecord } from "@/domain/persistence/store.js";

import { readNumber, readString } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";

/** The `usage_records` table plus the database file's own page statistics. */

export function readUsageRecords(statements: StatementCache, sinceIso: string): UsageRecord[] {
  return statements
    .many(
      `SELECT id, recorded_at, profile_id, provider_kind, model, thread_id, run_id,
              input_tokens, output_tokens, cached_input_tokens
       FROM usage_records WHERE recorded_at >= ? ORDER BY recorded_at DESC, id DESC`,
      [sinceIso],
    )
    .map((row) => ({
      id: readString(row, "id"),
      recordedAt: readString(row, "recorded_at"),
      profileId: readString(row, "profile_id"),
      providerKind: readString(row, "provider_kind"),
      model: readString(row, "model"),
      threadId: readString(row, "thread_id"),
      runId: readString(row, "run_id"),
      inputTokens: readNumber(row, "input_tokens"),
      outputTokens: readNumber(row, "output_tokens"),
      cachedInputTokens: readNumber(row, "cached_input_tokens"),
    }));
}

export function countUsageRecords(statements: StatementCache, olderThanIso: string): number {
  return count(statements, "SELECT COUNT(*) AS total FROM usage_records WHERE recorded_at < ?", [
    olderThanIso,
  ]);
}

export function countEvents(statements: StatementCache, olderThanIso: string): number {
  return count(statements, "SELECT COUNT(*) AS total FROM events WHERE at < ?", [olderThanIso]);
}

export function readDbStats(statements: StatementCache): DbStats {
  const pageSize = readPragma(statements, "page_size");
  return {
    sizeBytes: readPragma(statements, "page_count") * pageSize,
    reclaimableBytes: readPragma(statements, "freelist_count") * pageSize,
    eventCount: count(statements, "SELECT COUNT(*) AS total FROM events", []),
    usageRecordCount: count(statements, "SELECT COUNT(*) AS total FROM usage_records", []),
  };
}

function count(statements: StatementCache, sql: string, params: string[]): number {
  const row = statements.one(sql, params);
  return row === undefined ? 0 : readNumber(row, "total");
}

/** The three pragmas are fixed names, never user input. */
function readPragma(statements: StatementCache, name: string): number {
  const row = statements.one(`PRAGMA ${name}`);
  return row === undefined ? 0 : readNumber(row, name);
}
