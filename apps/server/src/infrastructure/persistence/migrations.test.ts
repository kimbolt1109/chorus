import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyMigrations, ensureIndexes, MIGRATIONS, readSchemaVersion } from "./migrations.js";

describe("applyMigrations", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
  });
  afterEach(() => db.close());

  it("applies every migration to a new database and returns how many ran", () => {
    expect(applyMigrations(db)).toBe(MIGRATIONS.length);
    expect(readSchemaVersion(db)).toBe(MIGRATIONS.length);
  });

  it("applies nothing when the database is already current", () => {
    applyMigrations(db);
    expect(applyMigrations(db)).toBe(0);
  });

  it("applies only the migrations the database has not seen", () => {
    const first = "CREATE TABLE a (id INTEGER)";
    const second = "CREATE TABLE b (id INTEGER)";
    applyMigrations(db, [first]);
    expect(applyMigrations(db, [first, second])).toBe(1);
    expect(readSchemaVersion(db)).toBe(2);
  });

  it("rolls a failing migration back and keeps the previous version", () => {
    const good = "CREATE TABLE a (id INTEGER)";
    const bad = "CREATE TABLE b (id INTEGER); CREATE TABLE a (id INTEGER)";
    expect(() => applyMigrations(db, [good, bad])).toThrow(/already exists/);
    expect(readSchemaVersion(db)).toBe(1);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").all();
    expect(tables).toEqual([]);
  });

  it("refuses a database whose version is newer than the migrations", () => {
    applyMigrations(db, ["CREATE TABLE a (id INTEGER)", "CREATE TABLE b (id INTEGER)"]);
    expect(() => applyMigrations(db, ["CREATE TABLE a (id INTEGER)"])).toThrow(
      /newer than this build supports/,
    );
  });
});

describe("ensureIndexes", () => {
  it("passes on every failure but a full disk", () => {
    const db = new DatabaseSync(":memory:");
    expect(() => ensureIndexes(db)).toThrow(/no such table/);
    db.close();
  });
});

describe("readSchemaVersion", () => {
  it("returns 0 for a database nothing was applied to", () => {
    const db = new DatabaseSync(":memory:");
    expect(readSchemaVersion(db)).toBe(0);
    db.close();
  });
});
