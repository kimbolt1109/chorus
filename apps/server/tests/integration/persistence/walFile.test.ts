import { statSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import {
  openSqliteCouncilStore,
  type SqliteCouncilStore,
} from "@/infrastructure/persistence/sqliteCouncilStore.js";

import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { aCouncil } from "@tests/support/councils.js";
import { anAssistantItem, aRun, aThread } from "@tests/support/entities.js";

const MB = 1024 * 1024;

describe("the size of the database's write-ahead log", () => {
  let backend: StoreBackend;
  let store: Store;
  let councils: SqliteCouncilStore;

  beforeEach(() => {
    backend = fileBackend();
    store = backend.open();
    councils = openSqliteCouncilStore({ path: backend.path });
  });
  afterEach(() => {
    councils.close();
    backend.dispose();
  });

  const walBytes = (): number => statSync(`${backend.path}-wal`).size;

  /** One large change, as a prune or a long turn makes, which the log must hold as a whole. */
  function writeLargeChange(): void {
    store.transaction((tx) => {
      tx.putThread(aThread());
      tx.putRun(aRun());
      for (let n = 0; n < 24; n += 1) {
        tx.putItem("thread-1", "run-1", anAssistantItem(`item-${n}`, "x".repeat(MB)));
      }
    });
  }

  it("is empty after a vacuum, with the council connection still open", () => {
    writeLargeChange();
    expect(walBytes()).toBeGreaterThan(24 * MB);
    store.vacuum();
    expect(walBytes()).toBe(0);
    expect(store.listItems(["run-1"])).toHaveLength(24);
  });

  it.each([
    ["main store", () => store.transaction((tx) => tx.putThread(aThread({ title: "Next" })))],
    [
      "council store",
      () => {
        const council = aCouncil();
        councils.appendEvent(council.id, { type: "council.created", council }, council);
      },
    ],
  ])("shrinks to 16 MB when the %s writes next", (_name, writeNext) => {
    writeLargeChange();
    expect(walBytes()).toBeGreaterThan(24 * MB);
    writeNext();
    expect(walBytes()).toBeLessThanOrEqual(16 * MB);
  });
});
