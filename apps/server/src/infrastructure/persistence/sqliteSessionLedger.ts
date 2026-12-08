import type { ExternalUsageSource } from "@/domain/usage/externalUsage.js";

import { readString } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";

/** The `provider_sessions` table: which sessions of other tools Chorus itself started. */

export interface ProviderSessionEntry {
  source: ExternalUsageSource;
  sessionId: string;
  threadId: string;
  at: string;
}

/** Keeps the first row of a session: recording the same source and session again changes nothing. */
export function writeProviderSession(
  statements: StatementCache,
  entry: ProviderSessionEntry,
): void {
  statements.run(
    `INSERT INTO provider_sessions (source, session_id, thread_id, first_seen_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (source, session_id) DO NOTHING`,
    [entry.source, entry.sessionId, entry.threadId, entry.at],
  );
}

export function readProviderSessionIds(
  statements: StatementCache,
  source: ExternalUsageSource,
): string[] {
  const rows = statements.many(
    `SELECT session_id FROM provider_sessions WHERE source = ? ORDER BY first_seen_at ASC, session_id ASC`,
    [source],
  );
  return rows.map((row) => readString(row, "session_id"));
}

export function readEarliestProviderSessionAt(statements: StatementCache): string | null {
  const row = statements.one(`SELECT MIN(first_seen_at) AS earliest FROM provider_sessions`);
  if (row === undefined || row["earliest"] === null) return null;
  return readString(row, "earliest");
}
