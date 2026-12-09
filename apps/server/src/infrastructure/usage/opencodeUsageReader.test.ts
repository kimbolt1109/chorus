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
    expect(JSON.parse(second.cursor.carry ?? "null")).toEqual({ legacy: 4000, v2: null });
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

const V2_SCHEMA = `
  CREATE TABLE IF NOT EXISTS session_v2 (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE IF NOT EXISTS session_message (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    type TEXT,
    seq INTEGER,
    time_created INTEGER,
    time_updated INTEGER,
    data TEXT
  );
`;

interface V2Fixture {
  id: string;
  sessionId?: string;
  type?: string;
  timeCreated?: number;
  timeUpdated?: number;
  data: string;
}

/** Opens a database that has both generations of tables, as OpenCode 2.x leaves it. */
function writeBoth(write: (db: DatabaseSync) => void): void {
  writeRows((db) => {
    db.exec(V2_SCHEMA);
    write(db);
  });
}

function putV2Session(db: DatabaseSync, id: string, directory: string | null): void {
  db.prepare("INSERT OR REPLACE INTO session_v2 (id, directory) VALUES (?, ?)").run(id, directory);
}

function putV2Message(db: DatabaseSync, fixture: V2Fixture): void {
  const created = fixture.timeCreated ?? 1764583200000;
  db.prepare(
    "INSERT OR REPLACE INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, 0, ?, ?, ?)",
  ).run(
    fixture.id,
    fixture.sessionId ?? "ses-1",
    fixture.type ?? "assistant",
    created,
    fixture.timeUpdated ?? created,
    fixture.data,
  );
}

/** The newer tables' spelling of the same message: `model.id` and no `role`. */
function v2AssistantData(
  tokens: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    model: { id: "deepseek-v4.1-flash", providerID: "opencode", variant: "high" },
    cost: 0.0123,
    ...(tokens === null ? {} : { tokens }),
    ...extra,
  });
}

describe("OpencodeUsageReader newer tables", () => {
  it("reads an assistant message of session_message in the shape of an early one", async () => {
    writeBoth((db) => {
      putSession(db, "ses-1", "C:\\work\\demo");
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });
    const early = await reader().readFile(databaseFile, null);

    const dir2 = await mkdtemp(join(tmpdir(), "chorus-opencode-usage-v2-"));
    try {
      const other = new DatabaseSync(join(dir2, "opencode.db"));
      other.exec(V2_SCHEMA);
      putV2Session(other, "ses-1", "C:\\work\\demo");
      putV2Message(other, { id: "msg-1", data: v2AssistantData(FULL_TOKENS) });
      other.close();

      const later = await new OpencodeUsageReader({ dataDir: dir2 }).readFile(
        join(dir2, "opencode.db"),
        null,
      );

      // The same message, spelt either way, comes out as the same row.
      expect(later.rows).toEqual(early.rows);
      expect(later.rows[0]).toMatchObject({
        model: "deepseek-v4.1-flash",
        inputTokens: 10,
        outputTokens: 25,
        reasoningTokens: 5,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        reportedCostUsd: 0.0123,
        startedByChorus: false,
        projectPath: "C:\\work\\demo",
      });
    } finally {
      await rm(dir2, { recursive: true, force: true });
    }
  });

  it("counts a message found in both tables once, with the newer row, and keeps rows of one table only", async () => {
    writeBoth((db) => {
      putSession(db, "ses-1", "C:\\work\\old");
      putV2Session(db, "ses-1", "C:\\work\\new");
      putMessage(db, { id: "msg-both", data: assistantData({ ...FULL_TOKENS, input: 10 }) });
      putMessage(db, { id: "msg-legacy-only", data: assistantData({ ...FULL_TOKENS, input: 11 }) });
      putV2Message(db, { id: "msg-both", data: v2AssistantData({ ...FULL_TOKENS, input: 99 }) });
      putV2Message(db, { id: "msg-v2-only", data: v2AssistantData({ ...FULL_TOKENS, input: 12 }) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows.map((row) => [row.messageKey, row.inputTokens, row.projectPath])).toEqual([
      ["msg-both", 99, "C:\\work\\new"],
      ["msg-legacy-only", 11, "C:\\work\\old"],
      ["msg-v2-only", 12, "C:\\work\\new"],
    ]);
  });

  it("ignores rows of other types and assistant rows without tokens", async () => {
    writeBoth((db) => {
      putV2Message(db, { id: "m-user", type: "user", data: v2AssistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-idle", type: "idle", data: JSON.stringify({ t: 1 }) });
      putV2Message(db, { id: "m-empty", data: v2AssistantData(null) });
      putV2Message(db, { id: "m-broken", data: "{not json" });
      putV2Message(db, { id: "m-ok", data: v2AssistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows.map((row) => row.messageKey)).toEqual(["m-ok"]);
    expect(read.skippedLines).toBe(1);
  });

  it("counts reasoning in the output tokens and keeps it as its own part, as the early rows do", async () => {
    writeBoth((db) => {
      putV2Message(db, {
        id: "m-1",
        data: v2AssistantData({ input: 1, output: 20, reasoning: 5, cache: { read: 2, write: 3 } }),
      });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows[0]).toMatchObject({
      inputTokens: 1,
      outputTokens: 25,
      reasoningTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
    });
  });

  it("names the model unknown when the row has none, and counts a session it cannot find", async () => {
    writeBoth((db) => {
      putV2Message(db, {
        id: "m-1",
        sessionId: "ses-missing",
        data: JSON.stringify({ tokens: { input: 4 } }),
      });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows).toEqual([
      expect.objectContaining({
        sessionId: "ses-missing",
        model: "unknown",
        projectPath: null,
        inputTokens: 4,
        reportedCostUsd: null,
      }),
    ]);
  });

  it("reads session_message without session_v2 and leaves the folder empty", async () => {
    writeRows((db) => {
      db.exec(
        "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)",
      );
      putV2Message(db, { id: "m-1", data: v2AssistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows).toEqual([expect.objectContaining({ messageKey: "m-1", projectPath: null })]);
  });

  it("leaves a session_message table with other columns alone and still reads the early table", async () => {
    writeRows((db) => {
      db.exec("CREATE TABLE session_message (id TEXT PRIMARY KEY, body TEXT)");
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows.map((row) => row.messageKey)).toEqual(["msg-1"]);
  });

  it("reads a database with only the newer tables", async () => {
    const db = new DatabaseSync(databaseFile);
    db.exec(V2_SCHEMA);
    putV2Session(db, "ses-1", "C:\\work\\demo");
    putV2Message(db, { id: "m-1", data: v2AssistantData(FULL_TOKENS) });
    db.close();

    const read = await reader().readFile(databaseFile, null);

    expect(read.rows.map((row) => row.messageKey)).toEqual(["m-1"]);
  });

  it("keeps a watermark for each table, so a newer-table message older than the early ones is read", async () => {
    writeBoth((db) => {
      putMessage(db, { id: "msg-1", timeUpdated: 9000, data: assistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-1", timeUpdated: 1000, data: v2AssistantData(FULL_TOKENS) });
    });
    const first = await reader().readFile(databaseFile, null);
    expect(first.rows.map((row) => row.messageKey)).toEqual(["msg-1", "m-1"]);
    expect(JSON.parse(first.cursor.carry ?? "null")).toEqual({ legacy: 9000, v2: 1000 });

    writeBoth((db) => {
      putV2Message(db, { id: "m-2", timeUpdated: 2000, data: v2AssistantData(FULL_TOKENS) });
    });
    const second = await reader().readFile(databaseFile, first.cursor);

    expect(second.rows.map((row) => row.messageKey)).toEqual(["m-2"]);
    expect(JSON.parse(second.cursor.carry ?? "null")).toEqual({ legacy: 9000, v2: 2000 });
  });

  it("returns nothing and keeps the watermarks when nothing changed", async () => {
    writeBoth((db) => {
      putMessage(db, { id: "msg-1", timeUpdated: 1000, data: assistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-1", timeUpdated: 2000, data: v2AssistantData(FULL_TOKENS) });
    });
    const first = await reader().readFile(databaseFile, null);

    const second = await reader().readFile(databaseFile, first.cursor);

    expect(second.rows).toEqual([]);
    expect(second.cursor.carry).toBe(first.cursor.carry);
  });

  it("reads the newer table once from an old plain-number carry and the early one from that number", async () => {
    writeBoth((db) => {
      putMessage(db, { id: "msg-old", timeUpdated: 1000, data: assistantData(FULL_TOKENS) });
      putMessage(db, { id: "msg-new", timeUpdated: 6000, data: assistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-old", timeUpdated: 100, data: v2AssistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-new", timeUpdated: 7000, data: v2AssistantData(FULL_TOKENS) });
    });
    const oldCursor = {
      path: databaseFile,
      size: 1,
      mtimeMs: 1,
      offset: 0,
      carry: "5000",
    };

    const read = await reader().readFile(databaseFile, oldCursor);

    // The early table resumes after 5000; the newer table, never read, is read in full.
    expect(read.rows.map((row) => row.messageKey)).toEqual(["msg-new", "m-old", "m-new"]);
    expect(JSON.parse(read.cursor.carry ?? "null")).toEqual({ legacy: 6000, v2: 7000 });

    const again = await reader().readFile(databaseFile, read.cursor);
    expect(again.rows).toEqual([]);
  });

  it("starts from nothing when the carry is not a number or JSON", async () => {
    writeBoth((db) => {
      putMessage(db, { id: "msg-1", data: assistantData(FULL_TOKENS) });
      putV2Message(db, { id: "m-1", data: v2AssistantData(FULL_TOKENS) });
    });

    const read = await reader().readFile(databaseFile, {
      path: databaseFile,
      size: 1,
      mtimeMs: 1,
      offset: 0,
      carry: "garbage",
    });

    expect(read.rows).toHaveLength(2);
  });

  it("keeps the old watermark of a table that is no longer there", async () => {
    writeRows(() => undefined);
    const read = await reader().readFile(databaseFile, {
      path: databaseFile,
      size: 1,
      mtimeMs: 1,
      offset: 0,
      carry: JSON.stringify({ legacy: 5, v2: 6 }),
    });

    expect(read.rows).toEqual([]);
    expect(JSON.parse(read.cursor.carry ?? "null")).toEqual({ legacy: 5, v2: 6 });
  });

  it("retries a locked database and reads both tables once the lock is released", async () => {
    writeBoth((db) => {
      putV2Message(db, { id: "m-1", data: v2AssistantData(FULL_TOKENS) });
    });
    const locker = new DatabaseSync(databaseFile);
    locker.exec("BEGIN EXCLUSIVE");
    const release = setTimeout(() => {
      locker.exec("ROLLBACK");
      locker.close();
    }, 250);

    try {
      const read = await reader().readFile(databaseFile, null);
      expect(read.rows.map((row) => row.messageKey)).toEqual(["m-1"]);
    } finally {
      clearTimeout(release);
      if (locker.isOpen) {
        locker.exec("ROLLBACK");
        locker.close();
      }
    }
  });
});
