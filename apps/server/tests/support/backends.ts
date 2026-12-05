import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openSqliteStore } from "@/infrastructure/persistence/sqliteStore.js";
import type { Store } from "@/domain/persistence/store.js";

/** A clock that advances one second per call, so event timestamps are deterministic. */
export function createStepClock(startSecond = 0): () => string {
  let second = startSecond;
  return () => new Date(Date.UTC(2026, 11, 6, 12, 0, second++)).toISOString();
}

export interface StoreBackend {
  name: string;
  /** Opens the store; for the file backend, reopening reads the same database. */
  open(clock?: () => string): Store;
  /** Closes a store opened by this backend; closing twice is a no-op. */
  close(store: Store): void;
  /** The database path (":memory:" for the memory backend). */
  path: string;
  /** Closes every store still open and removes the database files. */
  dispose(): void;
}

export function memoryBackend(): StoreBackend {
  const opened = new Set<Store>();
  return {
    name: "memory",
    path: ":memory:",
    open(clock = createStepClock()) {
      const store = openSqliteStore({ path: ":memory:", clock });
      opened.add(store);
      return store;
    },
    close: (store) => closeOnce(opened, store),
    dispose() {
      closeAll(opened);
    },
  };
}

export function fileBackend(): StoreBackend {
  const directory = mkdtempSync(join(tmpdir(), "chorus-store-"));
  const path = join(directory, "state.sqlite");
  const opened = new Set<Store>();
  return {
    name: "file",
    path,
    open(clock = createStepClock()) {
      const store = openSqliteStore({ path, clock });
      opened.add(store);
      return store;
    },
    close: (store) => closeOnce(opened, store),
    dispose() {
      closeAll(opened);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export const BACKENDS: ReadonlyArray<[string, () => StoreBackend]> = [
  ["memory", memoryBackend],
  ["file", fileBackend],
];

function closeOnce(opened: Set<Store>, store: Store): void {
  if (opened.delete(store)) store.close();
}

function closeAll(opened: Set<Store>): void {
  for (const store of [...opened]) closeOnce(opened, store);
}
