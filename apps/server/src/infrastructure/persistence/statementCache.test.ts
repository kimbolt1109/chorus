import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { StatementCache } from "./statementCache.js";

describe("StatementCache", () => {
  let db: DatabaseSync;
  let statements: StatementCache;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)");
    statements = new StatementCache(db);
  });
  afterEach(() => db.close());

  it("runs an insert and reports the new row id", () => {
    const result = statements.run("INSERT INTO t (name) VALUES (?)", ["a"]);
    expect(Number(result.lastInsertRowid)).toBe(1);
  });

  it("returns undefined when a query matches no row", () => {
    expect(statements.one("SELECT name FROM t WHERE id = ?", [9])).toBeUndefined();
  });

  it("returns the first matching row", () => {
    statements.run("INSERT INTO t (name) VALUES (?)", ["a"]);
    statements.run("INSERT INTO t (name) VALUES (?)", ["b"]);
    expect(statements.one("SELECT name FROM t ORDER BY id")).toEqual({ name: "a" });
  });

  it("returns every matching row in order", () => {
    statements.run("INSERT INTO t (name) VALUES (?)", ["a"]);
    statements.run("INSERT INTO t (name) VALUES (?)", ["b"]);
    expect(statements.many("SELECT name FROM t ORDER BY id")).toEqual([
      { name: "a" },
      { name: "b" },
    ]);
  });

  it("yields matching rows one at a time, and a second use of the SQL does not reset them", () => {
    statements.run("INSERT INTO t (name) VALUES (?)", ["a"]);
    statements.run("INSERT INTO t (name) VALUES (?)", ["b"]);
    const select = "SELECT name FROM t WHERE id >= ? ORDER BY id";

    const rows = statements.iterate(select, [1]);
    expect(rows.next().value).toEqual({ name: "a" });
    expect(statements.many(select, [2])).toEqual([{ name: "b" }]);
    expect([...rows]).toEqual([{ name: "b" }]);
  });

  it("serves repeated calls of the same SQL with different parameters", () => {
    statements.run("INSERT INTO t (name) VALUES (?)", ["a"]);
    statements.run("INSERT INTO t (name) VALUES (?)", ["b"]);
    const find = "SELECT name FROM t WHERE id = ?";
    expect(statements.one(find, [1])).toEqual({ name: "a" });
    expect(statements.one(find, [2])).toEqual({ name: "b" });
  });
});
