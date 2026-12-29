import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyMigrations,
  MIGRATIONS,
  readSchemaVersion,
} from "@/infrastructure/persistence/migrations.js";

import { fileBackend, memoryBackend, type StoreBackend } from "@tests/support/backends.js";
import { aProject, aRun, anAssistantItem, aThread } from "@tests/support/entities.js";
import { onFullDisk } from "@tests/support/smallDisk.js";
import { appErrorFrom } from "@tests/support/thrown.js";

function withRawDatabase<T>(path: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

describe("file database", () => {
  let backend: StoreBackend;

  beforeEach(() => {
    backend = fileBackend();
  });
  afterEach(() => backend.dispose());

  it("keeps its data when the store is closed and opened again", () => {
    const first = backend.open();
    first.transaction((tx) => {
      tx.putProject(aProject());
      tx.appendEvent("shell", { type: "project.upserted" });
    });
    backend.close(first);

    const second = backend.open();
    expect(second.getProject("project-1")).toEqual(aProject());
    expect(second.headSeq("shell")).toBe(1);
  });

  it("continues the seq counter after a reopen", () => {
    const first = backend.open();
    first.transaction((tx) => tx.appendEvent("shell", { type: "a" }));
    backend.close(first);

    const second = backend.open();
    const next = second.transaction((tx) => tx.appendEvent("shell", { type: "b" }));
    expect(next.seq).toBe(2);
  });

  it("migrates a new database to the latest schema version", () => {
    backend.close(backend.open());
    expect(withRawDatabase(backend.path, readSchemaVersion)).toBe(MIGRATIONS.length);
  });

  it("does not run migrations again when the database is reopened", () => {
    backend.close(backend.open());
    backend.close(backend.open());
    expect(withRawDatabase(backend.path, readSchemaVersion)).toBe(MIGRATIONS.length);
    expect(withRawDatabase(backend.path, (db) => applyMigrations(db))).toBe(0);
  });

  it("adds the usage table to a baseline database without losing its rows", () => {
    withRawDatabase(backend.path, (db) => applyMigrations(db, MIGRATIONS.slice(0, 2)));
    withRawDatabase(backend.path, (db) => {
      db.exec(
        `INSERT INTO events (stream, at, type, payload_json)
         VALUES ('shell', '2026-12-06T12:00:00.000Z', 'project.upserted', '{}')`,
      );
    });

    const store = backend.open();
    expect(store.headSeq("shell")).toBe(1);
    expect(store.readDbStats().usageRecordCount).toBe(0);
    expect(withRawDatabase(backend.path, readSchemaVersion)).toBe(MIGRATIONS.length);
    backend.close(store);
  });

  it("opens the database in write-ahead logging mode", () => {
    const store = backend.open();
    const mode = withRawDatabase(backend.path, (db) => db.prepare("PRAGMA journal_mode").get());
    expect(mode).toEqual({ journal_mode: "wal" });
    backend.close(store);
  });

  describe("whose disk is full when it is opened", () => {
    const indexes = () =>
      withRawDatabase(backend.path, (db) =>
        db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_unfinished'").all(),
      );

    it("opens a database from before the indexes without them, and adds them once there is room", () => {
      const first = backend.open();
      const running = aRun({ status: "running" });
      first.transaction((tx) => {
        tx.putProject(aProject());
        tx.putThread(aThread());
        tx.putRun(running);
      });
      backend.close(first);
      withRawDatabase(backend.path, (db) => {
        db.exec("DROP INDEX runs_unfinished; DROP INDEX items_unfinished; VACUUM");
      });
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

      const store = onFullDisk(() => backend.open());

      const warnings = stderr.mock.calls.map(([line]) => String(line));
      stderr.mockRestore();
      expect(warnings).toEqual([expect.stringMatching(/"level":"warn".*disk is full/)]);
      expect(store.listUnfinishedRuns()).toEqual([running]);
      backend.close(store);
      expect(indexes()).toEqual([]);

      backend.close(backend.open());
      expect(indexes()).toHaveLength(2);
    });

    it("does not open a new database, which would have no tables", () => {
      expect(() => onFullDisk(() => backend.open())).toThrow(/full/);
    });
  });

  it("refuses a database written by a newer build", () => {
    backend.close(backend.open());
    withRawDatabase(backend.path, (db) =>
      db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`),
    );
    expect(() => backend.open()).toThrow(/newer than this build supports/);
  });

  it("skips a migration another connection applied between the version read and the lock", () => {
    const migrations = ["CREATE TABLE a (id INTEGER)", "CREATE TABLE b (id INTEGER)"];
    const winner = new DatabaseSync(backend.path);
    const loser = new DatabaseSync(backend.path);
    try {
      let raced = false;
      const losing = new Proxy(loser, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property, target);
          if (property !== "exec" || typeof value !== "function") {
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (sql: string) => {
            if (sql === "BEGIN IMMEDIATE" && !raced) {
              raced = true;
              applyMigrations(winner, migrations);
            }
            return value.call(target, sql);
          };
        },
      });

      expect(applyMigrations(losing, migrations)).toBe(0);
      expect(raced).toBe(true);
      expect(readSchemaVersion(loser)).toBe(migrations.length);
    } finally {
      winner.close();
      loser.close();
    }
  });
});

describe("in-memory database", () => {
  it("starts empty every time it is opened", () => {
    const backend = memoryBackend();
    backend.open().transaction((tx) => tx.putProject(aProject()));
    expect(backend.open().listProjects()).toEqual([]);
    backend.dispose();
  });
});

describe("corrupt rows", () => {
  let backend: StoreBackend;

  beforeEach(() => {
    backend = fileBackend();
    const store = backend.open();
    store.transaction((tx) => {
      tx.putProject(aProject());
      tx.putThread(aThread());
      tx.putRun(aRun());
      tx.putItem("thread-1", "run-1", anAssistantItem("item-1"));
    });
    backend.close(store);
  });
  afterEach(() => backend.dispose());

  function corrupt(table: string, json: string): void {
    withRawDatabase(backend.path, (db) => {
      db.prepare(`UPDATE ${table} SET payload_json = ?`).run(json);
    });
  }

  it("names the table and id of a project that fails schema validation", () => {
    corrupt("projects", JSON.stringify({ id: "project-1" }));
    const error = appErrorFrom(() => backend.open().getProject("project-1"));
    expect(error.code).toBe("internal");
    expect(error.message).toContain("projects");
    expect(error.message).toContain("project-1");
  });

  it("names the table and id of a thread in a transaction's list that fails schema validation", () => {
    corrupt("threads", JSON.stringify({ id: "thread-1" }));
    const error = appErrorFrom(() =>
      backend.open().transaction((tx) => tx.listThreads({ includeArchived: true })),
    );
    expect(error.message).toContain("threads");
    expect(error.message).toContain("thread-1");
  });

  it("names the run and item ids of an item that fails schema validation", () => {
    corrupt("items", JSON.stringify({ type: "assistant_message" }));
    const error = appErrorFrom(() => backend.open().transaction((tx) => tx.listItems(["run-1"])));
    expect(error.message).toContain("items");
    expect(error.message).toContain("run-1/item-1");
  });

  it("names the table when the stored text is not JSON", () => {
    corrupt("runs", "{not json");
    const error = appErrorFrom(() => backend.open().getRun("run-1"));
    expect(error.code).toBe("internal");
    expect(error.message).toContain("runs");
    expect(error.message).toContain("not valid JSON");
  });
});
