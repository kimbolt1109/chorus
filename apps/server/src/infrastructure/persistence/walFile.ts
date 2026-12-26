import type { DatabaseSync } from "node:sqlite";

/** What the write-ahead log keeps on disk once its content is in the database. */
const WAL_KEEPS_BYTES = 16 * 1024 * 1024;

/**
 * Without a limit the log stays as large as the largest change ever made. Every connection needs
 * the setting: the one that writes next is the one that shortens the file.
 */
export function limitWalFile(db: DatabaseSync): void {
  db.exec(`PRAGMA journal_size_limit = ${WAL_KEEPS_BYTES}`);
}

/** Moves the log into the database and empties the file, unless another reader still needs it. */
export function emptyWalFile(db: DatabaseSync): void {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}
