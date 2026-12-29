import { DatabaseSync } from "node:sqlite";

import { AppError, type BackendCli, type Timer } from "@chorus/core";

import type { StoredBackend, StoredBackendSelection } from "@/domain/backends/storedBackend.js";
import type { Store, StoreWriter } from "@/domain/persistence/store.js";
import type {
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
} from "@/domain/usage/externalUsage.js";

import { addMissingColumns } from "./addedColumns.js";
import { findMentionedIds } from "./idMentions.js";
import { applyMigrations, ensureIndexes } from "./migrations.js";
import {
  deleteBackend,
  readBackend,
  readBackends,
  readBackendSelection,
  resetSelectionsOfBackend,
  writeBackend,
  writeBackendSelection,
} from "./sqliteBackends.js";
import { writing } from "./refusedWrites.js";
import { SqliteEventFeed } from "./sqliteEventFeed.js";
import {
  iterateExternalUsage,
  readUsageFileCursor,
  writeExternalUsageRow,
  writeUsageFileCursor,
} from "./sqliteExternalUsage.js";
import {
  readEarliestProviderSessionAt,
  readProviderSessionIds,
  writeProviderSession,
  type ProviderSessionEntry,
} from "./sqliteSessionLedger.js";
import { deleteTimer, readTimer, readTimers, writeTimer } from "./sqliteTimers.js";
import { SqliteUsageReader } from "./sqliteUsageReader.js";
import { SqliteWriter } from "./sqliteWriter.js";
import { StatementCache } from "./statementCache.js";
import { UnreadableRows } from "./unreadableRows.js";
import { emptyWalFile, limitWalFile } from "./walFile.js";

export interface SqliteStoreOptions {
  /** A file path, or ":memory:" for a throwaway database. */
  path: string;
  /** ISO-8601 timestamps for appended events. */
  clock: () => string;
  /** Shared with the other stores on the same database, so the count covers them all. */
  unreadableRows?: UnreadableRows;
}

const IN_MEMORY = ":memory:";

export function openSqliteStore(options: SqliteStoreOptions): Store {
  const db = new DatabaseSync(options.path);
  try {
    configure(db, options.path);
    applyMigrations(db);
    ensureIndexes(db);
    addMissingColumns(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const statements = new StatementCache(db);
  return new SqliteStore(
    db,
    statements,
    new SqliteEventFeed(statements, options.clock),
    options.clock,
    options.unreadableRows ?? new UnreadableRows(),
  );
}

function configure(db: DatabaseSync, path: string): void {
  db.exec("PRAGMA busy_timeout = 5000");
  if (path !== IN_MEMORY) db.exec("PRAGMA journal_mode = WAL");
  limitWalFile(db);
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA temp_store = MEMORY");
}

class SqliteStore extends SqliteUsageReader implements Store {
  private readonly writer: SqliteWriter;
  private usageVersion = 0;

  constructor(
    private readonly db: DatabaseSync,
    statements: StatementCache,
    feed: SqliteEventFeed,
    private readonly clock: () => string,
    private readonly unreadableRows: UnreadableRows,
  ) {
    super(statements, feed, unreadableRows.leaveOut);
    this.writer = new SqliteWriter(statements, feed, () => {
      this.usageVersion += 1;
    });
  }

  unreadableRowCount(): number {
    return this.unreadableRows.count;
  }

  usageDataVersion(): number {
    return this.usageVersion;
  }

  findMentionedIds(ids: ReadonlySet<string>): Set<string> {
    return findMentionedIds(this.statements, ids);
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
    emptyWalFile(this.db);
  }

  upsertExternalUsage(rows: readonly ExternalUsageRow[]): void {
    if (rows.length === 0) return;
    this.atomically(() => {
      for (const row of rows) writeExternalUsageRow(this.statements, row);
    });
    this.usageVersion += 1;
  }

  listExternalUsage(sinceIso: string | null): ExternalUsageRow[] {
    return [...this.iterateExternalUsage(sinceIso)];
  }

  iterateExternalUsage(sinceIso: string | null): Iterable<ExternalUsageRow> {
    return iterateExternalUsage(this.statements, sinceIso);
  }

  getUsageFileCursor(source: ExternalUsageSource, path: string): UsageFileCursor | null {
    return readUsageFileCursor(this.statements, source, path);
  }

  saveUsageFileCursor(source: ExternalUsageSource, cursor: UsageFileCursor): void {
    writeUsageFileCursor(this.statements, source, cursor);
  }

  recordProviderSession(entry: ProviderSessionEntry): void {
    writeProviderSession(this.statements, entry);
    this.usageVersion += 1;
  }

  listProviderSessionIds(source: ExternalUsageSource): string[] {
    return readProviderSessionIds(this.statements, source);
  }

  earliestProviderSessionAt(): string | null {
    return readEarliestProviderSessionAt(this.statements);
  }

  listBackends(): StoredBackend[] {
    return readBackends(this.statements, this.onUnreadable);
  }

  getBackend(id: string): StoredBackend | null {
    return readBackend(this.statements, id);
  }

  saveBackend(backend: StoredBackend): void {
    writeBackend(this.statements, backend);
  }

  removeBackend(id: string): void {
    const at = this.clock();
    this.atomically(() => {
      resetSelectionsOfBackend(this.statements, id, at);
      deleteBackend(this.statements, id);
    });
  }

  getBackendSelection(cli: BackendCli): StoredBackendSelection | null {
    return readBackendSelection(this.statements, cli);
  }

  saveBackendSelection(selection: StoredBackendSelection): void {
    writeBackendSelection(this.statements, selection);
  }

  listTimers(): Timer[] {
    return readTimers(this.statements, this.onUnreadable);
  }

  getTimer(id: string): Timer | null {
    return readTimer(this.statements, id);
  }

  saveTimer(timer: Timer): void {
    writeTimer(this.statements, timer);
  }

  removeTimer(id: string): void {
    deleteTimer(this.statements, id);
  }

  close(): void {
    this.db.close();
  }

  private atomically<T>(work: () => T): T {
    if (this.db.isTransaction) {
      throw new AppError("internal", "Store transactions cannot be nested");
    }
    writing(() => this.db.exec("BEGIN IMMEDIATE"));
    try {
      const result = work();
      writing(() => this.db.exec("COMMIT"));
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
