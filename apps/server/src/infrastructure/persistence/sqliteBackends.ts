import { AppError, BackendCliSchema, type BackendCli } from "@chorus/core";
import { z } from "zod";

import type { StoredBackend, StoredBackendSelection } from "@/domain/backends/storedBackend.js";

import { decodePayload, encodePayload, readNumber, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";
import { readRows, type UnreadableRowHandler } from "./unreadableRows.js";

/**
 * The `backends` and `backend_selections` tables. A backend's token is stored as the opaque
 * `tokenCipher` text in its own column and never inside `options`.
 */

const OptionsSchema = z.record(z.string(), z.string());
const SelectionModeSchema = z.enum(["official", "custom"]);

const BACKEND_COLUMNS = `id, cli, name, base_url, model_name, max_context_length, options,
  token_cipher, created_at, updated_at`;
const SELECTION_COLUMNS = `cli, mode, backend_id, official_snapshot, updated_at`;

/** Oldest first; backends created at the same time are ordered by id so the result is stable. */
export function readBackends(
  statements: StatementCache,
  onUnreadable: UnreadableRowHandler,
): StoredBackend[] {
  const rows = statements.many(
    `SELECT ${BACKEND_COLUMNS} FROM backends ORDER BY created_at ASC, id ASC`,
  );
  return readRows("backends", rows, toStoredBackend, onUnreadable);
}

export function readBackend(statements: StatementCache, id: string): StoredBackend | null {
  const row = statements.one(`SELECT ${BACKEND_COLUMNS} FROM backends WHERE id = ?`, [id]);
  return row === undefined ? null : toStoredBackend(row);
}

/** Inserts the backend, or replaces every column of the one with the same id. */
export function writeBackend(statements: StatementCache, backend: StoredBackend): void {
  statements.run(
    `INSERT INTO backends (${BACKEND_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET cli = excluded.cli, name = excluded.name,
       base_url = excluded.base_url, model_name = excluded.model_name,
       max_context_length = excluded.max_context_length, options = excluded.options,
       token_cipher = excluded.token_cipher, created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
    [
      backend.id,
      backend.cli,
      backend.name,
      backend.baseUrl,
      backend.modelName,
      backend.maxContextLength,
      encodePayload(backend.options),
      backend.tokenCipher,
      backend.createdAt,
      backend.updatedAt,
    ],
  );
}

export function deleteBackend(statements: StatementCache, id: string): void {
  statements.run(`DELETE FROM backends WHERE id = ?`, [id]);
}

/** Puts every tool that used this backend back on its official account. Keeps the snapshot. */
export function resetSelectionsOfBackend(
  statements: StatementCache,
  backendId: string,
  updatedAt: string,
): void {
  statements.run(
    `UPDATE backend_selections SET mode = 'official', backend_id = NULL, updated_at = ?
     WHERE backend_id = ?`,
    [updatedAt, backendId],
  );
}

export function readBackendSelection(
  statements: StatementCache,
  cli: BackendCli,
): StoredBackendSelection | null {
  const row = statements.one(`SELECT ${SELECTION_COLUMNS} FROM backend_selections WHERE cli = ?`, [
    cli,
  ]);
  return row === undefined ? null : toStoredSelection(row);
}

export function writeBackendSelection(
  statements: StatementCache,
  selection: StoredBackendSelection,
): void {
  statements.run(
    `INSERT INTO backend_selections (${SELECTION_COLUMNS})
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (cli) DO UPDATE SET mode = excluded.mode, backend_id = excluded.backend_id,
       official_snapshot = excluded.official_snapshot, updated_at = excluded.updated_at`,
    [
      selection.cli,
      selection.mode,
      selection.backendId,
      selection.officialSnapshot,
      selection.updatedAt,
    ],
  );
}

function toStoredBackend(row: Row): StoredBackend {
  const id = readString(row, "id");
  return {
    id,
    cli: readCli(row, "backends", id),
    name: readString(row, "name"),
    baseUrl: readString(row, "base_url"),
    modelName: readString(row, "model_name"),
    maxContextLength:
      row["max_context_length"] === null ? null : readNumber(row, "max_context_length"),
    options: decodePayload(OptionsSchema, { table: "backends", id }, readString(row, "options")),
    tokenCipher: readNullableString(row, "token_cipher"),
    createdAt: readString(row, "created_at"),
    updatedAt: readString(row, "updated_at"),
  };
}

function toStoredSelection(row: Row): StoredBackendSelection {
  const cli = readString(row, "cli");
  const mode = SelectionModeSchema.safeParse(readString(row, "mode"));
  if (!mode.success) {
    throw new AppError("internal", `Stored backend_selections row "${cli}" has an unknown mode`);
  }
  return {
    cli: readCli(row, "backend_selections", cli),
    mode: mode.data,
    backendId: readNullableString(row, "backend_id"),
    officialSnapshot: readNullableString(row, "official_snapshot"),
    updatedAt: readString(row, "updated_at"),
  };
}

function readCli(row: Row, table: string, id: string): BackendCli {
  const result = BackendCliSchema.safeParse(readString(row, "cli"));
  if (!result.success) {
    throw new AppError("internal", `Stored ${table} row "${id}" has an unknown tool`);
  }
  return result.data;
}

function readNullableString(row: Row, column: string): string | null {
  return row[column] === null ? null : readString(row, column);
}
