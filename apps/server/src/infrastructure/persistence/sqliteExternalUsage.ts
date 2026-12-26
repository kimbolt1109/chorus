import { AppError } from "@chorus/core";

import type {
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
} from "@/domain/usage/externalUsage.js";

import { readNumber, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";

/** The `external_usage` and `external_usage_files` tables: other tools' counts and read cursors. */

const SOURCES: readonly ExternalUsageSource[] = ["claude_code", "codex", "opencode"];

/** Inserts or replaces one row. The caller wraps a batch in one transaction. */
export function writeExternalUsageRow(statements: StatementCache, row: ExternalUsageRow): void {
  statements.run(
    `INSERT INTO external_usage (source, message_key, session_id, at, model, project_path,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
       reported_cost_usd, started_by_chorus, cache_write_1h_tokens, inherited_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, message_key) DO UPDATE SET session_id = excluded.session_id,
       at = excluded.at, model = excluded.model, project_path = excluded.project_path,
       input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
       cache_read_tokens = excluded.cache_read_tokens,
       cache_write_tokens = excluded.cache_write_tokens,
       reasoning_tokens = excluded.reasoning_tokens,
       reported_cost_usd = excluded.reported_cost_usd,
       started_by_chorus = excluded.started_by_chorus,
       cache_write_1h_tokens = excluded.cache_write_1h_tokens,
       inherited_tokens = excluded.inherited_tokens`,
    [
      row.source,
      row.messageKey,
      row.sessionId,
      row.at,
      row.model,
      row.projectPath,
      row.inputTokens,
      row.outputTokens,
      row.cacheReadTokens,
      row.cacheWriteTokens,
      row.reasoningTokens,
      row.reportedCostUsd,
      row.startedByChorus ? 1 : 0,
      row.cacheWrite1hTokens ?? 0,
      row.inheritedTokens ?? 0,
    ],
  );
}

/**
 * Oldest first; rows with the same time are ordered by source and key so the result is stable.
 * The rows are read one at a time, so a caller that folds them never holds the whole table.
 */
export function* iterateExternalUsage(
  statements: StatementCache,
  sinceIso: string | null,
): Generator<ExternalUsageRow, void, undefined> {
  const columns = `source, message_key, session_id, at, model, project_path, input_tokens,
    output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, reported_cost_usd,
    started_by_chorus, cache_write_1h_tokens, inherited_tokens`;
  const order = "ORDER BY at ASC, source ASC, message_key ASC";
  const rows =
    sinceIso === null
      ? statements.iterate(`SELECT ${columns} FROM external_usage ${order}`)
      : statements.iterate(`SELECT ${columns} FROM external_usage WHERE at >= ? ${order}`, [
          sinceIso,
        ]);
  for (const row of rows) yield toExternalUsageRow(row);
}

export function readUsageFileCursor(
  statements: StatementCache,
  source: ExternalUsageSource,
  path: string,
): UsageFileCursor | null {
  const row = statements.one(
    `SELECT path, size, mtime_ms, offset, carry FROM external_usage_files
     WHERE source = ? AND path = ?`,
    [source, path],
  );
  if (row === undefined) return null;
  return {
    path: readString(row, "path"),
    size: readNumber(row, "size"),
    mtimeMs: readNumber(row, "mtime_ms"),
    offset: readNumber(row, "offset"),
    carry: readNullableString(row, "carry"),
  };
}

export function writeUsageFileCursor(
  statements: StatementCache,
  source: ExternalUsageSource,
  cursor: UsageFileCursor,
): void {
  statements.run(
    `INSERT INTO external_usage_files (source, path, size, mtime_ms, offset, carry)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
       offset = excluded.offset, carry = excluded.carry`,
    [source, cursor.path, cursor.size, cursor.mtimeMs, cursor.offset, cursor.carry],
  );
}

function toExternalUsageRow(row: Row): ExternalUsageRow {
  const cacheWrite1hTokens = readNumber(row, "cache_write_1h_tokens");
  const inheritedTokens = readNumber(row, "inherited_tokens");
  return {
    source: readSource(row),
    sessionId: readString(row, "session_id"),
    messageKey: readString(row, "message_key"),
    at: readString(row, "at"),
    model: readString(row, "model"),
    projectPath: readNullableString(row, "project_path"),
    inputTokens: readNumber(row, "input_tokens"),
    outputTokens: readNumber(row, "output_tokens"),
    cacheReadTokens: readNumber(row, "cache_read_tokens"),
    cacheWriteTokens: readNumber(row, "cache_write_tokens"),
    ...(cacheWrite1hTokens === 0 ? {} : { cacheWrite1hTokens }),
    reasoningTokens: readNumber(row, "reasoning_tokens"),
    ...(inheritedTokens === 0 ? {} : { inheritedTokens }),
    reportedCostUsd: readNullableNumber(row, "reported_cost_usd"),
    startedByChorus: readNumber(row, "started_by_chorus") !== 0,
  };
}

function readSource(row: Row): ExternalUsageSource {
  const value = readString(row, "source");
  const source = SOURCES.find((candidate) => candidate === value);
  if (source === undefined) {
    throw new AppError("internal", `Stored external_usage row has an unknown source "${value}"`);
  }
  return source;
}

function readNullableString(row: Row, column: string): string | null {
  return row[column] === null ? null : readString(row, column);
}

function readNullableNumber(row: Row, column: string): number | null {
  return row[column] === null ? null : readNumber(row, column);
}
