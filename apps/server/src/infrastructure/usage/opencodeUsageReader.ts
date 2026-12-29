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

/**
 * OpenCode keeps two generations of tables. The first (`message`, `session`) holds the early
 * sessions. Version 2 writes new sessions to `session_message` and `session_v2`, and the early
 * messages were copied there under the same ids, so a message found in both is one message.
 */
const LEGACY_COLUMNS = ["id", "session_id", "time_created", "time_updated", "data"] as const;
const V2_COLUMNS = ["id", "session_id", "type", "time_created", "time_updated", "data"] as const;
const SESSION_COLUMNS = ["id", "directory"] as const;

const ORDER_CLAUSE = " ORDER BY m.time_updated, m.id";

/**
 * Only the fields `parseMessage` reads, as JSON text, so a message's whole content never enters
 * this process. NULL for a value that is not text, "" for text that is not JSON. `->` keeps each
 * value's own JSON spelling, so numbers and booleans read as they were stored.
 */
const USAGE_FIELDS = `CASE WHEN typeof(m.data) <> 'text' THEN NULL
  WHEN json_valid(m.data) THEN json_object('role', m.data -> '$.role', 'modelID', m.data -> '$.modelID',
    'model', m.data -> '$.model', 'cost', m.data -> '$.cost', 'tokens', m.data -> '$.tokens')
  ELSE '' END AS data`;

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

/** How far each table has been read: the newest `time_updated` seen, or null when never read. */
interface Watermarks {
  legacy: number | null;
  v2: number | null;
}

/** What the rows read so far add up to. */
interface Folded {
  rows: Map<string, ExternalUsageRow>;
  newest: Watermarks;
  skippedLines: number;
}

type ParsedMessage =
  { kind: "row"; row: ExternalUsageRow } | { kind: "ignored" } | { kind: "unreadable" };

/** How one generation of tables spells an assistant message. */
interface Spelling {
  /** The model id: `modelID` in the early rows, `model.id` in the newer ones. */
  modelOf: (record: Record<string, unknown>) => unknown;
  /** Early rows say `role`; newer rows are selected by their `type` column instead. */
  checksRole: boolean;
}

const LEGACY: Spelling = { modelOf: (record) => record.modelID, checksRole: true };
const V2: Spelling = { modelOf: (record) => asObject(record.model)?.id, checksRole: false };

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
    const { rows, newest, skippedLines } = await readWithRetry(path, since);

    return {
      rows: [...rows.values()],
      cursor: { path, size, mtimeMs, offset: 0, carry: JSON.stringify(newest) },
      skippedLines,
    };
  }

  private databasePath(): string {
    return join(this.options.dataDir, DATABASE_FILE);
  }
}

/** Reads what changed in each table since its watermark. A table that is not there is skipped. */
function readTables(path: string, since: Watermarks): Folded {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const folded: Folded = { rows: new Map(), newest: { ...since }, skippedLines: 0 };
    // Early messages first, so the copy in the newer table replaces the same message.
    if (hasColumns(db, "message", LEGACY_COLUMNS)) {
      const sql = legacySql(hasColumns(db, "session", SESSION_COLUMNS), since.legacy !== null);
      const stored = db.prepare(sql).iterate(...(since.legacy === null ? [] : [since.legacy]));
      fold(folded, "legacy", stored, LEGACY);
    }
    if (hasColumns(db, "session_message", V2_COLUMNS)) {
      const sql = v2Sql(hasColumns(db, "session_v2", SESSION_COLUMNS), since.v2 !== null);
      const stored = db.prepare(sql).iterate(...(since.v2 === null ? [] : [since.v2]));
      fold(folded, "v2", stored, V2);
    }
    return folded;
  } finally {
    db.close();
  }
}

/** Adds one table's rows as they are read, so no table is ever held whole. */
function fold(
  folded: Folded,
  generation: keyof Watermarks,
  stored: Iterable<Row>,
  spelling: Spelling,
): void {
  for (const row of stored) {
    const message = toStoredMessage(row);
    if (message === null) {
      folded.skippedLines += 1;
      continue;
    }
    const known = folded.newest[generation];
    folded.newest[generation] =
      known === null ? message.timeUpdated : Math.max(known, message.timeUpdated);
    const parsed = parseMessage(message, spelling);
    if (parsed.kind === "row") folded.rows.set(parsed.row.messageKey, parsed.row);
    else if (parsed.kind === "unreadable") folded.skippedLines += 1;
  }
}

function legacySql(joinsSessions: boolean, isIncremental: boolean): string {
  const directory = joinsSessions ? "s.directory" : "NULL";
  const join = joinsSessions ? " LEFT JOIN session s ON s.id = m.session_id" : "";
  return `SELECT m.id AS id, m.session_id AS session_id, m.time_created AS time_created,
  m.time_updated AS time_updated, ${USAGE_FIELDS}, ${directory} AS directory
  FROM message m${join}${isIncremental ? " WHERE m.time_updated > ?" : ""}${ORDER_CLAUSE}`;
}

function v2Sql(joinsSessions: boolean, isIncremental: boolean): string {
  const directory = joinsSessions ? "s.directory" : "NULL";
  const join = joinsSessions ? " LEFT JOIN session_v2 s ON s.id = m.session_id" : "";
  return `SELECT m.id AS id, m.session_id AS session_id, m.time_created AS time_created,
  m.time_updated AS time_updated, ${USAGE_FIELDS}, ${directory} AS directory
  FROM session_message m${join} WHERE m.type = 'assistant'${isIncremental ? " AND m.time_updated > ?" : ""}${ORDER_CLAUSE}`;
}

/** Whether the table exists with every one of these columns. An older OpenCode has no v2 tables. */
function hasColumns(db: DatabaseSync, table: string, columns: readonly string[]): boolean {
  const found = new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => column.name),
  );
  return columns.every((column) => found.has(column));
}

async function readWithRetry(path: string, since: Watermarks): Promise<Folded> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return readTables(path, since);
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

/**
 * The watermarks kept in a cursor's `carry`. A carry from before the newer tables was read is a
 * plain number: the early table was read up to it and the newer table never, so it is read once.
 */
function parseCarry(carry: string | null): Watermarks {
  const none: Watermarks = { legacy: null, v2: null };
  if (carry === null) return none;
  if (carry.trimStart().startsWith("{")) {
    try {
      const value = asObject(JSON.parse(carry) as unknown);
      return { legacy: watermark(value?.legacy), v2: watermark(value?.v2) };
    } catch {
      return none;
    }
  }
  const legacy = Number(carry);
  return { legacy: carry.trim() !== "" && Number.isFinite(legacy) ? legacy : null, v2: null };
}

function watermark(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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

/** Both generations count a message the same way: reasoning is part of the output tokens. */
function parseMessage(message: StoredMessage, spelling: Spelling): ParsedMessage {
  let value: unknown;
  try {
    value = JSON.parse(message.data);
  } catch {
    return { kind: "unreadable" };
  }

  const record = asObject(value);
  if (record === null || (spelling.checksRole && record.role !== "assistant")) {
    return { kind: "ignored" };
  }
  const tokens = asObject(record.tokens);
  if (tokens === null) return { kind: "ignored" };

  const at = new Date(message.timeCreated);
  if (Number.isNaN(at.getTime())) return { kind: "unreadable" };

  const cache = asObject(tokens.cache) ?? {};
  const reasoningTokens = countOf(tokens.reasoning);
  const model = spelling.modelOf(record);
  return {
    kind: "row",
    row: {
      source: "opencode",
      sessionId: message.sessionId,
      messageKey: message.id,
      at: at.toISOString(),
      model: typeof model === "string" && model !== "" ? model : "unknown",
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
