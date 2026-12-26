import { AppError, TimerSchema, type Timer } from "@chorus/core";

import { decodeJson, encodePayload, readString, type Row } from "./rowCodec.js";
import type { StatementCache } from "./statementCache.js";
import { readRows, type UnreadableRowHandler } from "./unreadableRows.js";

/** The `timers` table: timed messages with their trigger and delivery results as JSON columns. */

const COLUMNS = `id, message, targets, "trigger", state, fire_at, created_at, delivered_at,
  deliveries, error`;

/** Oldest first; timers created at the same time are ordered by id so the result is stable. */
export function readTimers(
  statements: StatementCache,
  onUnreadable: UnreadableRowHandler,
): Timer[] {
  const rows = statements.many(`SELECT ${COLUMNS} FROM timers ORDER BY created_at ASC, id ASC`);
  return readRows("timers", rows, toTimer, onUnreadable);
}

export function readTimer(statements: StatementCache, id: string): Timer | null {
  const row = statements.one(`SELECT ${COLUMNS} FROM timers WHERE id = ?`, [id]);
  return row === undefined ? null : toTimer(row);
}

/** Inserts the timer, or replaces every column of the one with the same id. */
export function writeTimer(statements: StatementCache, timer: Timer): void {
  statements.run(
    `INSERT INTO timers (${COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET message = excluded.message, targets = excluded.targets,
       "trigger" = excluded."trigger", state = excluded.state, fire_at = excluded.fire_at,
       created_at = excluded.created_at, delivered_at = excluded.delivered_at,
       deliveries = excluded.deliveries, error = excluded.error`,
    [
      timer.id,
      timer.message,
      encodePayload(timer.targets),
      encodePayload(timer.trigger),
      timer.state,
      timer.fireAt,
      timer.createdAt,
      timer.deliveredAt,
      encodePayload(timer.deliveries),
      timer.error,
    ],
  );
}

export function deleteTimer(statements: StatementCache, id: string): void {
  statements.run(`DELETE FROM timers WHERE id = ?`, [id]);
}

/** Rebuilds the timer from its columns and checks it against the contract's schema. */
function toTimer(row: Row): Timer {
  const id = readString(row, "id");
  const source = { table: "timers", id };
  const result = TimerSchema.safeParse({
    id,
    message: readString(row, "message"),
    targets: decodeJson(source, readString(row, "targets")),
    trigger: decodeJson(source, readString(row, "trigger")),
    state: readString(row, "state"),
    fireAt: readNullableString(row, "fire_at"),
    createdAt: readString(row, "created_at"),
    deliveredAt: readNullableString(row, "delivered_at"),
    deliveries: decodeJson(source, readString(row, "deliveries")),
    error: readNullableString(row, "error"),
  });
  if (!result.success) {
    const issue = result.error.issues[0];
    const detail =
      issue === undefined ? "unknown issue" : `${issue.path.join(".")}: ${issue.message}`;
    throw new AppError(
      "internal",
      `Stored timers row "${id}" failed schema validation (${detail})`,
      {
        cause: result.error,
      },
    );
  }
  return result.data;
}

function readNullableString(row: Row, column: string): string | null {
  return row[column] === null ? null : readString(row, column);
}
