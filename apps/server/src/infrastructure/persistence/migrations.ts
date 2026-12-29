import type { DatabaseSync } from "node:sqlite";

import { AppError } from "@chorus/core";

import { UNFINISHED_RUN_STATUSES } from "@/domain/persistence/storeQueries.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { refusalReason } from "./refusedWrites.js";

/**
 * Forward-only. Entry `i` upgrades a database from `user_version` i to i + 1. Never edit a
 * shipped entry; append a new one. Plain CREATE TABLE (no IF NOT EXISTS) makes a rerun fail loudly.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );

  CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    archived INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX threads_by_project ON threads (project_id, archived, updated_at);
  CREATE INDEX threads_by_archived ON threads (archived, updated_at);

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    UNIQUE (thread_id, ordinal)
  );

  CREATE TABLE items (
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    pos INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (run_id, item_id)
  );
  CREATE INDEX items_by_run ON items (run_id, pos);
  CREATE INDEX items_by_thread ON items (thread_id);

  CREATE TABLE requests (
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (thread_id, request_id)
  );
  CREATE INDEX requests_by_status ON requests (thread_id, status);
  CREATE INDEX requests_by_run ON requests (thread_id, run_id);

  CREATE TABLE team_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX team_runs_by_project ON team_runs (project_id, created_at);
  CREATE INDEX team_runs_by_created ON team_runs (created_at);

  CREATE TABLE team_tasks (
    run_id TEXT NOT NULL REFERENCES team_runs (id) ON DELETE CASCADE,
    task_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (run_id, task_id)
  );

  CREATE TABLE team_messages (
    run_id TEXT NOT NULL REFERENCES team_runs (id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    at TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (run_id, message_id)
  );
  CREATE INDEX team_messages_by_time ON team_messages (run_id, at);

  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );

  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    stream TEXT NOT NULL,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX events_by_stream ON events (stream, seq);
  CREATE INDEX events_by_time ON events (at);

  CREATE TABLE stream_bounds (
    stream TEXT PRIMARY KEY,
    pruned_through INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE workflows (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX workflows_by_project ON workflows (project_id, updated_at);

  CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX workflow_runs_by_workflow ON workflow_runs (workflow_id, created_at);
  CREATE INDEX workflow_runs_by_status ON workflow_runs (status, created_at);

  CREATE TABLE human_questions (
    id TEXT PRIMARY KEY,
    workflow_run_id TEXT NOT NULL REFERENCES workflow_runs (id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX human_questions_by_status ON human_questions (status, created_at);

  CREATE TABLE scheduled_tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX scheduled_tasks_by_project ON scheduled_tasks (project_id, updated_at);

  CREATE TABLE schedule_deliveries (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES scheduled_tasks (id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX schedule_deliveries_by_task ON schedule_deliveries (task_id, at);
  CREATE INDEX schedule_deliveries_by_time ON schedule_deliveries (at);
  `,
  `
  CREATE TABLE usage_records (
    id TEXT PRIMARY KEY,
    recorded_at TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    provider_kind TEXT NOT NULL,
    model TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL
  );
  CREATE INDEX usage_records_by_time ON usage_records (recorded_at);
  CREATE INDEX usage_records_by_profile ON usage_records (profile_id, recorded_at);
  `,
  `
  CREATE INDEX human_questions_by_run ON human_questions (workflow_run_id, status, created_at);
  `,
  `
  CREATE TABLE external_usage (
    source TEXT NOT NULL,
    message_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    at TEXT NOT NULL,
    model TEXT NOT NULL,
    project_path TEXT,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER NOT NULL,
    reported_cost_usd REAL,
    started_by_chorus INTEGER NOT NULL,
    PRIMARY KEY (source, message_key)
  );
  CREATE INDEX external_usage_by_time ON external_usage (at);

  CREATE TABLE external_usage_files (
    source TEXT NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms REAL NOT NULL,
    offset INTEGER NOT NULL,
    carry TEXT,
    PRIMARY KEY (source, path)
  );
  `,
  `
  CREATE TABLE provider_sessions (
    source TEXT NOT NULL,
    session_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (source, session_id)
  );
  CREATE INDEX provider_sessions_by_time ON provider_sessions (first_seen_at);

  CREATE TABLE backends (
    id TEXT PRIMARY KEY,
    cli TEXT NOT NULL,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    model_name TEXT NOT NULL,
    max_context_length INTEGER,
    options TEXT NOT NULL,
    token_cipher TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX backends_by_created ON backends (created_at);

  CREATE TABLE backend_selections (
    cli TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    backend_id TEXT,
    official_snapshot TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE timers (
    id TEXT PRIMARY KEY,
    message TEXT NOT NULL,
    targets TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    state TEXT NOT NULL,
    fire_at TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT,
    deliveries TEXT NOT NULL,
    error TEXT
  );
  CREATE INDEX timers_by_created ON timers (created_at);
  `,
  `
  CREATE TABLE councils (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX councils_by_created ON councils (created_at);

  CREATE TABLE council_events (
    council_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_json TEXT NOT NULL,
    PRIMARY KEY (council_id, seq)
  );
  `,
];

/**
 * True for a run that has not ended. A query must repeat this text exactly to use the index below.
 * The JSON is checked first, so one damaged row cannot fail the index and with it the start.
 */
export const RUN_IS_UNFINISHED = `CASE WHEN json_valid(payload_json)
  THEN json_extract(payload_json, '$.status') END
  IN (${UNFINISHED_RUN_STATUSES.map((status) => `'${status}'`).join(", ")})`;

/** The same for an entry of a turn, such as a command that was still running. */
export const ITEM_IS_UNFINISHED = `CASE WHEN json_valid(payload_json)
  THEN json_extract(payload_json, '$.status') END IN ('running', 'pending')`;

/**
 * Made at every start when missing, not by a migration: a build refuses a database with a higher
 * version than it knows, and going back to an older build must stay possible. SQLite keeps the
 * index up to date for such a build too. A changed condition needs a new index name.
 */
const INDEXES = `
  CREATE INDEX IF NOT EXISTS runs_unfinished ON runs (thread_id, ordinal) WHERE ${RUN_IS_UNFINISHED};
  CREATE INDEX IF NOT EXISTS items_unfinished ON items (thread_id, run_id)
    WHERE ${ITEM_IS_UNFINISHED};
`;

/** The indexes only make a start faster, so a full disk leaves them for a later one. */
export function ensureIndexes(db: DatabaseSync, logger: Logger = getLogger("store")): void {
  try {
    db.exec(INDEXES);
  } catch (error) {
    if (refusalReason(error) !== "full") throw error;
    logger.warn("the disk is full; starting is slower until the database's indexes fit", { error });
  }
}

export function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  const version = row?.["user_version"];
  if (typeof version !== "number") {
    throw new AppError("internal", "Could not read the database schema version");
  }
  return version;
}

/** Applies the migrations the database has not seen; returns how many ran. */
export function applyMigrations(
  db: DatabaseSync,
  migrations: readonly string[] = MIGRATIONS,
): number {
  const current = readSchemaVersion(db);
  if (current > migrations.length) {
    throw new AppError(
      "internal",
      `Database schema version ${current} is newer than this build supports (${migrations.length})`,
    );
  }
  let applied = 0;
  for (let version = current; version < migrations.length; version += 1) {
    const sql = migrations[version];
    if (sql === undefined) continue;
    if (applyMigration(db, version, sql)) applied += 1;
  }
  return applied;
}

/**
 * Takes the write lock before trusting the version: another connection may have applied this
 * migration between the caller's read and the lock. Returns false when it had.
 */
function applyMigration(db: DatabaseSync, version: number, sql: string): boolean {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (readSchemaVersion(db) > version) {
      db.exec("ROLLBACK");
      return false;
    }
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${version + 1}`);
    db.exec("COMMIT");
    return true;
  } catch (cause) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw cause;
  }
}
