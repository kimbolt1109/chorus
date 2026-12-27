import { DatabaseSync } from "node:sqlite";

import type { Store } from "@/domain/persistence/store.js";
import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";

const ROOM = 1_000_000;

export interface SmallDisk {
  store: Store;
  /** From here on SQLite refuses whatever needs another page, as it does on a full disk. */
  fill(): void;
  makeRoom(): void;
}

/** A real store whose disk a test can fill. Rows of a few kilobytes always need another page. */
export function openStoreOnSmallDisk(clock: () => string): SmallDisk {
  const { exec } = DatabaseSync.prototype;
  const opened: DatabaseSync[] = [];
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (!opened.includes(this)) opened.push(this);
    exec.call(this, sql);
  };
  let store: Store;
  try {
    store = openSqliteStore({ path: ":memory:", clock });
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
  const limitTo = (pages: number) => () => {
    for (const db of opened) db.prepare(`PRAGMA max_page_count = ${pages}`).get();
  };
  // SQLite never goes below the pages that are there.
  return { store, fill: limitTo(1), makeRoom: limitTo(ROOM) };
}
