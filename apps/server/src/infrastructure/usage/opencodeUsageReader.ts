import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  UsageFileCursor,
  UsageFileRead,
} from "@/domain/usage/externalUsage.js";

const DATABASE_FILE = "opencode.db";
const MESSAGES_SQL = `SELECT m.id AS id, m.session_id AS session_id, m.time_created AS time_created,
  m.time_updated AS time_updated, m.data AS data, s.directory AS directory
  FROM message m LEFT JOIN session s ON s.id = m.session_id`;
const SINCE_CLAUSE = " WHERE m.time_updated > ?";
const ORDER_CLAUSE = " ORDER BY m.time_updated, m.id";

/** Extra attempts after the first one when the database is busy or locked. */
const BUSY_RETRIES = 3;
const BUSY_RETRY_DELAY_MS = 200;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const PRIMARY_RESULT_CODE_MASK = 0xff;

type Row = Record<string, SQLOutputValue>;

export interface OpencodeUsageReaderOptions {
  /** OpenCode's data folder, normally `~/.local/share/opencode`. */
  dataDir: string;
}

interface StoredMessage {
  id: string;
  sessionId: string;
  timeCreated: number;
  timeUpdated: number;
  data: string;
  directory: string | null;
}

type ParsedMessage =
  { kind: "row"; row: ExternalUsageRow } | { kind: "ignored" } | { kind: "unreadable" };

/**
 * Reads the token counts OpenCode keeps in its own SQLite database. The database is opened
 * read-only and is never written; a busy or locked database is retried, then reported.
 */
export class OpencodeUsageReader implements ExternalUsageReader {
  readonly source = "opencode" as const;

  constructor(private readonly options: OpencodeUsageReaderOptions) {}

  async listFiles(): Promise<string[]> {
    const path = this.databasePath();
    try {
      return (await stat(path)).isFile() ? [path] : [];
    } catch (error: unknown) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async readFile(path: string, previous: UsageFileCursor | null): Promise<UsageFileRead> {
    const { size, mtimeMs } = await stat(path);
    const usable = previous !== null && previous.path === path ? previous : null;
    const since = parseCarry(usable?.carry ?? null);
    const rows = await queryWithRetry(path, since);

    const usageRows: ExternalUsageRow[] = [];
    let skippedLines = 0;
    let newest = since;

    for (const row of rows) {
      const message = toStoredMessage(row);
      if (message === null) {
        skippedLines += 1;
        continue;
      }
      newest = newest === null ? message.timeUpdated : Math.max(newest, message.timeUpdated);
      const parsed = parseMessage(message);
      if (parsed.kind === "row") usageRows.push(parsed.row);
      else if (parsed.kind === "unreadable") skippedLines += 1;
    }

    return {
      rows: usageRows,
      cursor: {
        path,
        size,
        mtimeMs,
        offset: 0,
        carry: newest === null ? (usable?.carry ?? null) : String(newest),
      },
      skippedLines,
    };
  }

  private databasePath(): string {
    return join(this.options.dataDir, DATABASE_FILE);
  }
}

function queryMessages(path: string, since: number | null): Row[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const statement = db.prepare(
      since === null
        ? `${MESSAGES_SQL}${ORDER_CLAUSE}`
        : `${MESSAGES_SQL}${SINCE_CLAUSE}${ORDER_CLAUSE}`,
    );
    return since === null ? statement.all() : statement.all(since);
  } finally {
    db.close();
  }
}

async function queryWithRetry(path: string, since: number | null): Promise<Row[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return queryMessages(path, since);
    } catch (error: unknown) {
      if (attempt >= BUSY_RETRIES || !isBusy(error)) throw error;
      await delay(BUSY_RETRY_DELAY_MS);
    }
  }
}

function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errcode" in error)) return false;
  const code = error.errcode;
  if (typeof code !== "number") return false;
  const primary = code & PRIMARY_RESULT_CODE_MASK;
  return primary === SQLITE_BUSY || primary === SQLITE_LOCKED;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCarry(carry: string | null): number | null {
  if (carry === null) return null;
  const value = Number(carry);
  return Number.isFinite(value) ? value : null;
}

function toStoredMessage(row: Row): StoredMessage | null {
  const { id, session_id, time_created, time_updated, data, directory } = row;
  if (typeof id !== "string" || typeof session_id !== "string" || typeof data !== "string") {
    return null;
  }
  if (typeof time_created !== "number" || typeof time_updated !== "number") return null;
  return {
    id,
    sessionId: session_id,
    timeCreated: time_created,
    timeUpdated: time_updated,
    data,
    directory: typeof directory === "string" && directory !== "" ? directory : null,
  };
}

function parseMessage(message: StoredMessage): ParsedMessage {
  let value: unknown;
  try {
    value = JSON.parse(message.data);
  } catch {
    return { kind: "unreadable" };
  }

  const record = asObject(value);
  if (record === null || record.role !== "assistant") return { kind: "ignored" };
  const tokens = asObject(record.tokens);
  if (tokens === null) return { kind: "ignored" };

  const at = new Date(message.timeCreated);
  if (Number.isNaN(at.getTime())) return { kind: "unreadable" };

  const cache = asObject(tokens.cache) ?? {};
  const reasoningTokens = countOf(tokens.reasoning);
  return {
    kind: "row",
    row: {
      source: "opencode",
      sessionId: message.sessionId,
      messageKey: message.id,
      at: at.toISOString(),
      model:
        typeof record.modelID === "string" && record.modelID !== "" ? record.modelID : "unknown",
      projectPath: message.directory,
      inputTokens: countOf(tokens.input),
      outputTokens: countOf(tokens.output) + reasoningTokens,
      reasoningTokens,
      cacheReadTokens: countOf(cache.read),
      cacheWriteTokens: countOf(cache.write),
      reportedCostUsd: typeof record.cost === "number" ? record.cost : null,
      startedByChorus: false,
    },
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
