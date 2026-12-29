import { DatabaseSync } from "node:sqlite";

import type { Store } from "@/domain/persistence/store.js";
import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

const ROOM = 1_000_000;

interface Disk {
  /** From here on SQLite refuses whatever needs another page, as it does on a full disk. */
  fill(): void;
  makeRoom(): void;
}

export interface SmallDisk extends Disk {
  store: Store;
}

/** A real store whose disk a test can fill. Rows of a few kilobytes always need another page. */
export function openStoreOnSmallDisk(clock: () => string): SmallDisk {
  const { opened, ...disk } = onSmallDisk(() => openSqliteStore({ path: ":memory:", clock }));
  return { store: opened, ...disk };
}

/** Runs `open` while the disk is full already: no database it opens can grow by a page. */
export function onFullDisk<T>(open: () => T): T {
  const { exec } = DatabaseSync.prototype;
  const limited = new WeakSet<DatabaseSync>();
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (!limited.has(this)) this.prepare("PRAGMA max_page_count = 1").get();
    limited.add(this);
    exec.call(this, sql);
  };
  try {
    return open();
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
}

/** Whatever `open` opens keeps its databases on a disk that a test can fill. */
export function onSmallDisk<T>(open: () => T): Disk & { opened: T } {
  const { exec } = DatabaseSync.prototype;
  const databases: DatabaseSync[] = [];
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (!databases.includes(this)) databases.push(this);
    exec.call(this, sql);
  };
  let opened: T;
  try {
    opened = open();
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
  const limitTo = (pages: number) => () => {
    for (const db of databases) db.prepare(`PRAGMA max_page_count = ${pages}`).get();
  };
  // SQLite never goes below the pages that are there.
  return { opened, fill: limitTo(1), makeRoom: limitTo(ROOM) };
}

/** Small writes still fit into the pages a full disk leaves, until those are used up. */
export async function useUpLastPages(write: (text: string) => Promise<unknown>): Promise<void> {
  for (let count = 0; count < 1_000; count += 1) {
    const error = await write(`chat ${count}`).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    if (error instanceof StoreRefusedError) return;
    if (error !== null) throw error;
  }
  throw new Error("the disk never got full");
}
