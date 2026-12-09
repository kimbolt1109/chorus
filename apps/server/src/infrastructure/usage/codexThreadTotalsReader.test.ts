import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CodexThreadTotalsReader } from "./codexThreadTotalsReader.js";

const THREADS_SCHEMA = `CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  rollout_path TEXT,
  created_at INTEGER,
  updated_at INTEGER,
  model TEXT,
  cwd TEXT,
  tokens_used INTEGER,
  archived INTEGER NOT NULL DEFAULT 0
)`;

interface ThreadFixture {
  id: string;
  createdAt?: number | null;
  updatedAt?: number | null;
  model?: string | null;
  cwd?: string | null;
  tokens?: number | null;
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-codex-state-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function writeState(name: string, threads: readonly ThreadFixture[], schema = THREADS_SCHEMA) {
  const db = new DatabaseSync(join(dir, name));
  try {
    db.exec(schema);
    if (threads.length === 0) return;
    const insert = db.prepare(
      "INSERT INTO threads (id, created_at, updated_at, model, cwd, tokens_used) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const thread of threads) {
      insert.run(
        thread.id,
        thread.createdAt === undefined ? 1_796_000_000 : thread.createdAt,
        thread.updatedAt === undefined ? 1_796_000_100 : thread.updatedAt,
        thread.model === undefined ? "gpt-6.1-sol" : thread.model,
        thread.cwd === undefined ? "C:\\work\\demo" : thread.cwd,
        thread.tokens === undefined ? 1000 : thread.tokens,
      );
    }
  } finally {
    db.close();
  }
}

const reader = () => new CodexThreadTotalsReader({ codexHome: dir });

describe("CodexThreadTotalsReader", () => {
  it("reads every thread with tokens, with times in milliseconds", () => {
    writeState("state_5.sqlite", [
      { id: "a", createdAt: 1_796_000_000, updatedAt: 1_796_000_100, tokens: 4200 },
      { id: "b", createdAt: 1_795_000_000, model: null, cwd: null, tokens: 7 },
    ]);

    expect(reader().read()).toEqual([
      {
        id: "b",
        createdAtMs: 1_795_000_000_000,
        updatedAtMs: 1_796_000_100_000,
        model: null,
        cwd: null,
        tokens: 7,
      },
      {
        id: "a",
        createdAtMs: 1_796_000_000_000,
        updatedAtMs: 1_796_000_100_000,
        model: "gpt-6.1-sol",
        cwd: "C:\\work\\demo",
        tokens: 4200,
      },
    ]);
  });

  it("leaves out a thread with no tokens", () => {
    writeState("state_5.sqlite", [
      { id: "none", tokens: 0 },
      { id: "null", tokens: null },
      { id: "some", tokens: 5 },
    ]);

    expect(
      reader()
        .read()
        ?.map((thread) => thread.id),
    ).toEqual(["some"]);
  });

  it("uses the state file with the highest number", () => {
    writeState("state_4.sqlite", [{ id: "old" }]);
    writeState("state_10.sqlite", [{ id: "newer" }]);
    writeState("state_9.sqlite", [{ id: "between" }]);
    writeState("thread_history_1.sqlite", [{ id: "history" }]);

    expect(
      reader()
        .read()
        ?.map((thread) => thread.id),
    ).toEqual(["newer"]);
  });

  it("reads a time that is already in milliseconds as it is, and falls back to the update time", () => {
    writeState("state_5.sqlite", [
      { id: "ms", createdAt: 1_796_000_000_123, updatedAt: 1_796_000_000_456 },
      { id: "no-create", createdAt: null, updatedAt: 1_796_000_100 },
      { id: "no-time", createdAt: null, updatedAt: null },
    ]);

    expect(
      reader()
        .read()
        ?.map((thread) => [thread.id, thread.createdAtMs]),
    ).toEqual([
      ["no-create", 1_796_000_100_000],
      ["ms", 1_796_000_000_123],
    ]);
  });

  it("returns null when Codex's folder has no state file", () => {
    expect(reader().read()).toBeNull();
    writeState("thread_history_1.sqlite", [{ id: "a" }]);
    expect(reader().read()).toBeNull();
  });

  it("returns null when the folder is missing", () => {
    expect(new CodexThreadTotalsReader({ codexHome: join(dir, "absent") }).read()).toBeNull();
  });

  it("returns null for a database with no threads table", () => {
    writeState("state_5.sqlite", [], "CREATE TABLE other (id TEXT)");
    // `writeState` inserts nothing into a table it did not create, so the empty list is safe.
    expect(reader().read()).toBeNull();
  });

  it("returns null for a threads table in another layout", () => {
    writeState("state_5.sqlite", [], "CREATE TABLE threads (id TEXT, tokens INTEGER)");

    expect(reader().read()).toBeNull();
  });

  it("returns null for a file that is not a database", async () => {
    await writeFile(join(dir, "state_5.sqlite"), "this is not sqlite at all");

    expect(reader().read()).toBeNull();
  });

  it("returns null while the database is locked and reads it again afterwards", () => {
    writeState("state_5.sqlite", [{ id: "a" }]);
    const locker = new DatabaseSync(join(dir, "state_5.sqlite"));
    locker.exec("BEGIN EXCLUSIVE");
    try {
      expect(reader().read()).toBeNull();
    } finally {
      locker.exec("ROLLBACK");
      locker.close();
    }

    expect(
      reader()
        .read()
        ?.map((thread) => thread.id),
    ).toEqual(["a"]);
  });

  it("does not change the database file", async () => {
    writeState("state_5.sqlite", [{ id: "a" }]);
    const before = await readFile(join(dir, "state_5.sqlite"));

    const codex = reader();
    codex.read();
    codex.read();

    expect((await readFile(join(dir, "state_5.sqlite"))).equals(before)).toBe(true);
  });

  it("reads the file once while its size and modified time do not change", () => {
    writeState("state_5.sqlite", [{ id: "a" }]);
    const codex = reader();

    const first = codex.read();

    expect(codex.read()).toBe(first);
  });

  describe("after a good read", () => {
    async function touch(): Promise<void> {
      await utimes(join(dir, "state_5.sqlite"), new Date(), new Date(Date.now() + 5000));
    }

    it("returns the last good read while the database is locked, and reads afresh once it is free", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      const good = codex.read();
      expect(good).toHaveLength(1);

      await touch();
      const locker = new DatabaseSync(join(dir, "state_5.sqlite"));
      locker.exec("BEGIN EXCLUSIVE");
      try {
        expect(codex.read()).toBe(good);
        expect(codex.read()).toBe(good);
      } finally {
        locker.exec("ROLLBACK");
        locker.close();
      }

      const fresh = codex.read();
      expect(fresh).toEqual(good);
      expect(fresh).not.toBe(good);
    });

    it("returns null when the file has been deleted, because a deleted file is not a lock", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      expect(codex.read()).toHaveLength(1);

      await rm(join(dir, "state_5.sqlite"));

      expect(codex.read()).toBeNull();
    });

    it("reads a file that comes back after it was deleted", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      codex.read();
      await rm(join(dir, "state_5.sqlite"));
      expect(codex.read()).toBeNull();

      writeState("state_5.sqlite", [{ id: "b" }]);

      expect(codex.read()?.map((thread) => thread.id)).toEqual(["b"]);
    });

    it("returns null when the folder has been deleted", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      expect(codex.read()).toHaveLength(1);

      await rm(dir, { recursive: true, force: true });

      expect(codex.read()).toBeNull();
    });

    it("returns null when the file turns into a layout it does not read", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      expect(codex.read()).toHaveLength(1);

      await rm(join(dir, "state_5.sqlite"));
      writeState("state_5.sqlite", [], "CREATE TABLE threads (id TEXT, tokens INTEGER)");

      expect(codex.read()).toBeNull();
    });

    it("returns the last good read when the file cannot be read for another reason", async () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      const good = codex.read();

      // The same name is now a folder: it is there, but it cannot be opened as a database.
      await rm(join(dir, "state_5.sqlite"));
      await mkdir(join(dir, "state_5.sqlite"));

      expect(codex.read()).toBe(good);
    });

    it("returns null for a lock when there has never been a good read", () => {
      writeState("state_5.sqlite", [{ id: "a" }]);
      const codex = reader();
      const locker = new DatabaseSync(join(dir, "state_5.sqlite"));
      locker.exec("BEGIN EXCLUSIVE");
      try {
        expect(codex.read()).toBeNull();
      } finally {
        locker.exec("ROLLBACK");
        locker.close();
      }
    });
  });

  it("reads again when the database changes", async () => {
    writeState("state_5.sqlite", [{ id: "a" }]);
    const codex = reader();
    expect(codex.read()).toHaveLength(1);

    const db = new DatabaseSync(join(dir, "state_5.sqlite"));
    db.prepare(
      "INSERT INTO threads (id, created_at, tokens_used) VALUES ('b', 1796000500, 9)",
    ).run();
    db.close();
    await utimes(join(dir, "state_5.sqlite"), new Date(), new Date(Date.now() + 5000));

    expect(codex.read()).toHaveLength(2);
  });
});
