import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_PREFERENCES } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import { UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { OpencodeUsageReader } from "@/infrastructure/usage/opencodeUsageReader.js";
import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { recordingLogger } from "@tests/support/loggers.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const CREATED = Date.parse("2026-12-01T10:00:00.000Z");

const LEGACY_SCHEMA = `
  CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
`;
const V2_SCHEMA = `
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
`;

function tokens(input: number): Record<string, unknown> {
  return { input, output: 20, reasoning: 5, cache: { read: 300, write: 40 } };
}

describe("OpenCode's newer tables in the stored usage (integration)", () => {
  let backend: StoreBackend;
  let store: Store;
  let dir: string;
  let databaseFile: string;
  let service: UsageSummaryService;

  function withDatabase(write: (db: DatabaseSync) => void): void {
    const db = new DatabaseSync(databaseFile);
    try {
      write(db);
    } finally {
      db.close();
    }
  }

  function putLegacy(db: DatabaseSync, id: string, input: number): void {
    db.prepare("INSERT OR REPLACE INTO message VALUES (?, 's1', ?, ?, ?)").run(
      id,
      CREATED,
      CREATED,
      JSON.stringify({ role: "assistant", modelID: "demo-model", tokens: tokens(input) }),
    );
  }

  function putV2(db: DatabaseSync, id: string, input: number, updatedAfter = 1): void {
    db.prepare(
      "INSERT OR REPLACE INTO session_message VALUES (?, 's1', 'assistant', 0, ?, ?, ?)",
    ).run(
      id,
      CREATED,
      CREATED + updatedAfter,
      JSON.stringify({ model: { id: "demo-model" }, tokens: tokens(input) }),
    );
  }

  beforeEach(async () => {
    backend = fileBackend();
    store = backend.open();
    dir = await mkdtemp(join(tmpdir(), "chorus-opencode-v2-"));
    databaseFile = join(dir, "opencode.db");
    service = new UsageSummaryService({
      store,
      scanner: new ExternalUsageScanner({
        readers: [new OpencodeUsageReader({ dataDir: dir })],
        store,
        logger: recordingLogger().logger,
      }),
      getPreferences: () => DEFAULT_PREFERENCES,
      now: () => NOW,
      logger: recordingLogger().logger,
    });
  });

  afterEach(async () => {
    backend.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  it("replaces the stored early copy of a message with the newer row, and keeps the rest", async () => {
    withDatabase((db) => {
      db.exec(LEGACY_SCHEMA);
      db.prepare("INSERT INTO session VALUES ('s1', 'C:\\work\\demo')").run();
      putLegacy(db, "msg-both", 10);
      putLegacy(db, "msg-legacy-only", 11);
    });
    await service.rescan();
    expect(store.listExternalUsage(null).map((row) => [row.messageKey, row.inputTokens])).toEqual([
      ["msg-both", 10],
      ["msg-legacy-only", 11],
    ]);

    // OpenCode 2.x: the same message under the same id in the newer table, plus a new one.
    withDatabase((db) => {
      db.exec(V2_SCHEMA);
      putV2(db, "msg-both", 99);
      putV2(db, "msg-v2-only", 12);
    });
    await service.rescan();

    const rows = store.listExternalUsage(null);
    expect(rows.map((row) => [row.messageKey, row.inputTokens]).sort()).toEqual([
      ["msg-both", 99],
      ["msg-legacy-only", 11],
      ["msg-v2-only", 12],
    ]);
    const summary = service.summary({ range: "all" });
    // 99 + 11 + 12 input, and 3 messages of 20 + 5 output, 300 cache read and 40 cache write.
    expect(summary.totals).toMatchObject({
      inputTokens: 122,
      outputTokens: 75,
      reasoningTokens: 15,
      cacheReadTokens: 900,
      cacheWriteTokens: 120,
    });
  });

  it("reads the newer table once from a cursor the earlier version saved, then only what changed", async () => {
    withDatabase((db) => {
      db.exec(LEGACY_SCHEMA);
      db.exec(V2_SCHEMA);
      putLegacy(db, "msg-both", 10);
      putV2(db, "msg-both", 10);
      putV2(db, "msg-v2-only", 12);
    });
    // What the earlier version left in the store: the early table read up to its newest row.
    store.saveUsageFileCursor("opencode", {
      path: databaseFile,
      size: 1,
      mtimeMs: 1,
      offset: 0,
      carry: String(CREATED),
    });

    await service.rescan();
    const afterFirst = store.getUsageFileCursor("opencode", databaseFile);
    expect(
      store
        .listExternalUsage(null)
        .map((row) => row.messageKey)
        .sort(),
    ).toEqual(["msg-both", "msg-v2-only"]);
    expect(JSON.parse(afterFirst?.carry ?? "null")).toEqual({ legacy: CREATED, v2: CREATED + 1 });

    withDatabase((db) => putV2(db, "msg-later", 13, 5000));
    await service.rescan();

    expect(store.listExternalUsage(null)).toHaveLength(3);
  });
});
