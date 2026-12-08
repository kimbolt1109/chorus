import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OpencodeUsageReader } from "./opencodeUsageReader.js";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE IF NOT EXISTS message (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    time_created INTEGER,
    time_updated INTEGER,
    data TEXT
  );
`;

let dir: string;
let databaseFile: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-opencode-usage-"));
  databaseFile = join(dir, "opencode.db");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface MessageFixture {
  id: string;
  sessionId?: string;
  timeCreated?: number;
  timeUpdated?: number;
  data: string;
}

function writeRows(write: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(databaseFile);
  try {
    db.exec(SCHEMA);
    write(db);
  } finally {
    db.close();
  }
}

function putSession(db: DatabaseSync, id: string, directory: string | null): void {
  db.prepare("INSERT OR REPLACE INTO session (id, directory) VALUES (?, ?)").run(id, directory);
}

function putMessage(db: DatabaseSync, fixture: MessageFixture): void {
  const created = fixture.timeCreated ?? 1764583200000;
  db.prepare(
    "INSERT OR REPLACE INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
  ).run(
    fixture.id,
    fixture.sessionId ?? "ses-1",
    created,
    fixture.timeUpdated ?? created,
    fixture.data,
  );
}

function assistantData(
  tokens: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    role: "assistant",
    modelID: "deepseek-v4.1-flash",
    cost: 0.0123,
    ...(tokens === null ? {} : { tokens }),
    ...extra,
  });
}

const FULL_TOKENS = {
  input: 10,
  output: 20,
  reasoning: 5,
  total: 35,
  cache: { read: 300, write: 40 },
};

const reader = () => new OpencodeUsageReader({ dataDir: dir });

describe("OpencodeUsageReader", () => {
  it("reports its source", () => {
    expect(reader().source).toBe("opencode");
  });

  it("returns no files when the database does not exist", async () => {
    expect(await reader().listFiles()).toEqual([]);
  });

  it("lists the database file when it exists", async () => {
    writeRows(() => undefined);
    expect(await reader().listFiles()).toEqual([databaseFile]);
  });

  it("maps an assistant message to an ExternalUsageRow", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows).toEqual([
      {
        source: "opencode",
        sessionId: "ses-1",
        messageKey: "msg-1",
        at: "2025-12-01T10:00:00.000Z",
        model: "deepseek-v4.1-flash",
        projectPath: "C:\\work\\demo",
        inputTokens: 10,
        outputTokens: 25,
        reasoningTokens: 5,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        reportedCostUsd: 0.0123,
        startedByChorus: false,
      },
    ]);
    expect(read.skippedLines).toBe(0);
  });

  it("ignores user messages and assistant messages without tokens", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-user", data: JSON.stringify({ role: "user", model: "x" }) });
      putMessage(db, { id: "msg-no-tokens", data: assistantData(null) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows).toEqual([]);
    expect(read.skippedLines).toBe(0);
  });

  it("returns only messages updated since the last pass", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, {
        id: "msg-1",
        timeUpdated: 1000,
        data: assistantData({ ...FULL_TOKENS, input: 10 }),
      });
      putMessage(db, {
        id: "msg-2",
        timeUpdated: 2000,
        data: assistantData({ ...FULL_TOKENS, input: 20 }),
      });
    });
    const first = await reader().readFile(databaseFile, null);
    expect(first.rows.map((row) => row.messageKey)).toEqual(["msg-1", "msg-2"]);

    writeRows((db) => {
      putMessage(db, {
        id: "msg-1",
        timeUpdated: 3000,
        data: assistantData({ ...FULL_TOKENS, input: 99 }),
      });
      putMessage(db, {
        id: "msg-3",
        timeCreated: 3500,
        timeUpdated: 4000,
        data: assistantData({ ...FULL_TOKENS, input: 30 }),
      });
    });
    const second = await reader().readFile(databaseFile, first.cursor);

    expect(second.rows.map((row) => [row.messageKey, row.inputTokens])).toEqual([
      ["msg-1", 99],
      ["msg-3", 30],
    ]);
    expect(second.cursor.carry).toBe("4000");
  });

  it("counts a message with broken JSON as skipped", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-broken", data: "{not json" });
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows.map((row) => row.messageKey)).toEqual(["msg-1"]);
    expect(read.skippedLines).toBe(1);
  });

  it("treats missing token numbers as zero and a missing cost or session as null", async () => {
    writeRows((db) => {
      putMessage(db, {
        id: "msg-sparse",
        sessionId: "ses-unknown",
        data: assistantData({ input: 7 }, { cost: undefined }),
      });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows).toEqual([
      expect.objectContaining({
        messageKey: "msg-sparse",
        projectPath: null,
        inputTokens: 7,
        outputTokens: 0,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reportedCostUsd: null,
      }),
    ]);
  });

  it("does not change the database file", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });
    const before = await readFile(databaseFile);

    const opencode = reader();
    await opencode.readFile(databaseFile, null);
    await opencode.readFile(databaseFile, null);

    const after = await readFile(databaseFile);
    expect(after.equals(before)).toBe(true);
  });

  it("retries a locked database and reads it once the lock is released", async () => {
    writeRows((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });
    const locker = new DatabaseSync(databaseFile);
    locker.exec("BEGIN EXCLUSIVE");
    const release = setTimeout(() => {
      locker.exec("ROLLBACK");
      locker.close();
    }, 250);

    try {
      const read = await reader().readFile(databaseFile, null);
      expect(read.rows.map((row) => row.messageKey)).toEqual(["msg-1"]);
    } finally {
      clearTimeout(release);
      if (locker.isOpen) {
        locker.exec("ROLLBACK");
        locker.close();
      }
    }
  });

  it("rethrows the original error when the database stays locked", async () => {
    writeRows((db) => {
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });
    const locker = new DatabaseSync(databaseFile);
    locker.exec("BEGIN EXCLUSIVE");

    try {
      await expect(reader().readFile(databaseFile, null)).rejects.toMatchObject({
        errcode: 5,
        message: "database is locked",
      });
    } finally {
      locker.exec("ROLLBACK");
      locker.close();
    }
  });
});
