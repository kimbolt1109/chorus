import { DatabaseSync } from "node:sqlite";

import { AppError } from "@chorus/core";

import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type {
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
} from "@/domain/usage/externalUsage.js";

import { applyMigrations } from "./migrations.js";
import { SqliteEventFeed } from "./sqliteEventFeed.js";
import {
  readExternalUsage,
  readUsageFileCursor,
  writeExternalUsageRow,
  writeUsageFileCursor,
} from "./sqliteExternalUsage.js";
import { SqliteUsageReader } from "./sqliteUsageReader.js";
import { SqliteWriter } from "./sqliteWriter.js";
import { StatementCache } from "./statementCache.js";

export interface SqliteStoreOptions {
  /** A file path, or ":memory:" for a throwaway database. */
  path: string;
  /** ISO-8601 timestamps for appended events. */
  clock: () => string;
}

const IN_MEMORY = ":memory:";

export function openSqliteStore(options: SqliteStoreOptions): Store {
  const db = new DatabaseSync(options.path);
  try {
    configure(db, options.path);
    applyMigrations(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const statements = new StatementCache(db);
  return new SqliteStore(db, statements, new SqliteEventFeed(statements, options.clock));
}

function configure(db: DatabaseSync, path: string): void {
  db.exec("PRAGMA busy_timeout = 5000");
  if (path !== IN_MEMORY) db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA temp_store = MEMORY");
}

class SqliteStore extends SqliteUsageReader implements Store {
  private readonly writer: SqliteWriter;

  constructor(
    private readonly db: DatabaseSync,
    statements: StatementCache,
    feed: SqliteEventFeed,
  ) {
    super(statements, feed);
    this.writer = new SqliteWriter(statements, feed);
  }

  transaction<T>(fn: (tx: StoreWriter) => T): T {
    return this.atomically(() => {
      const result = fn(this.writer);
      if (isThenable(result)) {
        throw new AppError("internal", "Store transactions must be synchronous");
      }
      return result;
    });
  }

  pruneEvents(olderThan: string): number {
    return this.atomically(() => this.feed.prune(olderThan));
  }

  vacuum(): void {
    if (this.db.isTransaction) {
      throw new AppError("internal", "VACUUM cannot run inside a store transaction");
    }
    this.db.exec("VACUUM");
  }

  upsertExternalUsage(rows: readonly ExternalUsageRow[]): void {
    if (rows.length === 0) return;
    this.atomically(() => {
      for (const row of rows) writeExternalUsageRow(this.statements, row);
    });
  }

  listExternalUsage(sinceIso: string | null): ExternalUsageRow[] {
    return readExternalUsage(this.statements, sinceIso);
  }

  getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null {
    return readUsageFileCursor(this.statements, source, path);
  }

  saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void {
    writeUsageFileCursor(this.statements, source, cursor);
  }

  close(): void {
    this.db.close();
  }

  private atomically<T>(work: () => T): T {
    if (this.db.isTransaction) {
      throw new AppError("internal", "Store transactions cannot be nested");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

function isThenable(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
