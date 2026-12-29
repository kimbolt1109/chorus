import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import { createStepClock } from "@tests/support/backends.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { openStoreOnSmallDisk } from "@tests/support/smallDisk.js";

import { refusalReason, writing } from "./refusedWrites.js";

const thrownBy = (work: () => unknown): unknown => {
  try {
    writing(work);
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("refusalReason", () => {
  it("reads the primary code of an SQLite error and knows no other error", () => {
    const sqliteError = (errcode: number) => Object.assign(new Error("refused"), { errcode });
    expect(refusalReason(sqliteError(13))).toBe("full");
    expect(refusalReason(sqliteError(5 | (2 << 8)))).toBe("locked");
    expect(refusalReason(sqliteError(1))).toBeUndefined();
    expect(refusalReason(new Error("disk is full"))).toBeUndefined();
  });
});

describe("writing", () => {
  afterEach(removeTempDirs);

  it("says that the disk is full when SQLite finds no room", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (x TEXT); PRAGMA max_page_count = 1");
    const error = thrownBy(() => db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(9_000)));
    db.close();
    expect(error).toBeInstanceOf(StoreRefusedError);
    expect(error).toMatchObject({
      reason: "full",
      message: "Uriel cannot save this now, because the disk is full.",
      cause: { errcode: 13 },
    });
  });

  it("says that another program holds the database, and that it may only be read", () => {
    const path = join(createTempDir("chorus-db-"), "a.sqlite");
    const holder = new DatabaseSync(path);
    const db = new DatabaseSync(path);
    holder.exec("CREATE TABLE t (x TEXT); BEGIN IMMEDIATE");
    expect(thrownBy(() => db.exec("BEGIN IMMEDIATE"))).toMatchObject({ reason: "locked" });
    holder.exec("ROLLBACK");
    db.exec("PRAGMA query_only = ON");
    expect(thrownBy(() => db.exec("INSERT INTO t VALUES ('x')"))).toMatchObject({
      reason: "readOnly",
    });
    db.close();
    holder.close();
  });

  it("leaves a fault that no later try can mend as it is", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (x TEXT NOT NULL)");
    const error = thrownBy(() => db.exec("INSERT INTO t VALUES (NULL)"));
    db.close();
    expect(error).not.toBeInstanceOf(StoreRefusedError);
    expect(error).toBeInstanceOf(Error);
  });

  it("holds for a transaction of the store, which then has changed nothing", () => {
    const { store, fill, makeRoom } = openStoreOnSmallDisk(createStepClock());
    const save = (value: string) => store.transaction((tx) => tx.setValue("key", value));
    fill();
    expect(() => save("x".repeat(9_000))).toThrow(StoreRefusedError);
    makeRoom();
    save("short");
    store.close();
  });
});
