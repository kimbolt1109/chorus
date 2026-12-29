import { DatabaseSync } from "node:sqlite";

import {
  AppError,
  CouncilEventSchema,
  CouncilSchema,
  ValidationError,
  type Council,
  type CouncilEvent,
} from "@chorus/core";

import type {
  CouncilPage,
  CouncilPageRequest,
  CouncilStore,
} from "@/domain/council/councilPorts.js";

import { applyMigrations } from "./migrations.js";
import { decodePayload, encodePayload, readNumber, readString } from "./rowCodec.js";
import { readCouncilPage } from "./sqliteCouncilSummaries.js";
import { StatementCache } from "./statementCache.js";
import { readRows, UnreadableRows } from "./unreadableRows.js";
import { limitWalFile } from "./walFile.js";

export interface SqliteCouncilStoreOptions {
  /** The database file the main store uses, or ":memory:" for a throwaway database. */
  path: string;
  /** Shared with the main store, so its count covers councils too. */
  unreadableRows?: UnreadableRows;
}

const IN_MEMORY = ":memory:";

/**
 * Opens its own connection to the database and brings the schema up to date, so it works whether
 * or not the main store has opened the file yet. Close it with `close()`.
 */
export function openSqliteCouncilStore(options: SqliteCouncilStoreOptions): SqliteCouncilStore {
  const db = new DatabaseSync(options.path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (options.path !== IN_MEMORY) db.exec("PRAGMA journal_mode = WAL");
    limitWalFile(db);
    db.exec("PRAGMA synchronous = NORMAL");
    applyMigrations(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return new SqliteCouncilStore(db, options.unreadableRows);
}

/** Council event streams and their latest reduced state, in the `councils` and `council_events` tables. */
export class SqliteCouncilStore implements CouncilStore {
  private readonly statements: StatementCache;

  constructor(
    private readonly db: DatabaseSync,
    private readonly unreadableRows: UnreadableRows = new UnreadableRows(),
  ) {
    this.statements = new StatementCache(db);
  }

  /** Writes the event and the council's new state together, or neither. */
  appendEvent(councilId: string, event: CouncilEvent, nextState: Council): void {
    if (nextState.id !== councilId) {
      throw new ValidationError(
        `Council state "${nextState.id}" does not belong to council "${councilId}"`,
      );
    }
    const eventJson = encodePayload(event);
    const stateJson = encodePayload(nextState);
    this.atomically(() => {
      const next = this.statements.one(
        `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM council_events WHERE council_id = ?`,
        [councilId],
      );
      if (next === undefined) throw new AppError("internal", "Could not read the next event seq");
      this.statements.run(
        `INSERT INTO council_events (council_id, seq, event_json) VALUES (?, ?, ?)`,
        [councilId, readNumber(next, "next"), eventJson],
      );
      this.statements.run(
        `INSERT INTO councils (id, project_id, state_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id,
           state_json = excluded.state_json, updated_at = excluded.updated_at`,
        [councilId, nextState.projectId, stateJson, nextState.createdAt, nextState.updatedAt],
      );
    });
  }

  getCouncil(councilId: string): Council | null {
    const row = this.statements.one(`SELECT id, state_json FROM councils WHERE id = ?`, [
      councilId,
    ]);
    return row === undefined
      ? null
      : toCouncil(readString(row, "id"), readString(row, "state_json"));
  }

  /** Newest first. `undefined` lists every council; `null` only those without a project. */
  listCouncils(projectId?: string | null): Council[] {
    const rows =
      projectId === undefined
        ? this.statements.many(
            `SELECT id, state_json FROM councils ORDER BY created_at DESC, id DESC`,
          )
        : projectId === null
          ? this.statements.many(
              `SELECT id, state_json FROM councils WHERE project_id IS NULL
               ORDER BY created_at DESC, id DESC`,
            )
          : this.statements.many(
              `SELECT id, state_json FROM councils WHERE project_id = ?
               ORDER BY created_at DESC, id DESC`,
              [projectId],
            );
    return readRows(
      "councils",
      rows,
      (row) => toCouncil(readString(row, "id"), readString(row, "state_json")),
      this.unreadableRows.leaveOut,
    );
  }

  listCouncilSummaries(page: CouncilPageRequest): CouncilPage {
    return readCouncilPage(this.statements, page, this.unreadableRows.leaveOut);
  }

  listEvents(councilId: string): CouncilEvent[] {
    return this.statements
      .many(`SELECT seq, event_json FROM council_events WHERE council_id = ? ORDER BY seq ASC`, [
        councilId,
      ])
      .map((row) =>
        decodePayload(
          CouncilEventSchema,
          { table: "council_events", id: `${councilId}#${readNumber(row, "seq")}` },
          readString(row, "event_json"),
        ),
      );
  }

  close(): void {
    this.db.close();
  }

  private atomically(work: () => void): void {
    if (this.db.isTransaction) {
      throw new AppError("internal", "Council store transactions cannot be nested");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function toCouncil(id: string, stateJson: string): Council {
  return decodePayload(CouncilSchema, { table: "councils", id }, stateJson);
}
