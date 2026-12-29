import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import type {
  ExternalUsageReader,
  ExternalUsageRow,
  UsageFileCursor,
} from "@/domain/usage/externalUsage.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import {
  applyMigrations,
  MIGRATIONS,
  readSchemaVersion,
} from "@/infrastructure/persistence/migrations.js";

import { BACKENDS, fileBackend, type StoreBackend } from "@tests/support/backends.js";

function aRow(overrides: Partial<ExternalUsageRow> = {}): ExternalUsageRow {
  return {
    source: "claude_code",
    sessionId: "session-1",
    messageKey: "msg-1:req-1",
    at: "2026-12-06T12:00:00.000Z",
    model: "claude-sonnet-5-5",
    projectPath: "C:/work/example",
    inputTokens: 100,
    outputTokens: 5,
    cacheReadTokens: 40,
    cacheWriteTokens: 10,
    reasoningTokens: 0,
    reportedCostUsd: null,
    startedByChorus: false,
    ...overrides,
  };
}

function aCursor(overrides: Partial<UsageFileCursor> = {}): UsageFileCursor {
  return {
    path: "C:/home/.claude/projects/a/one.jsonl",
    size: 2048,
    mtimeMs: 1_765_000_000_000.5,
    offset: 2000,
    carry: null,
    ...overrides,
  };
}

describe.each(BACKENDS)("sqlite external usage (%s)", (_name, createBackend) => {
  let backend: StoreBackend;
  let store: Store;

  beforeEach(() => {
    backend = createBackend();
    store = backend.open();
  });
  afterEach(() => backend.dispose());

  it("stores external usage rows and returns them oldest first", () => {
    const newest = aRow({ messageKey: "m3", at: "2026-12-08T09:00:00.000Z" });
    const oldest = aRow({
      messageKey: "m1",
      at: "2026-12-06T09:00:00.000Z",
      source: "opencode",
      reportedCostUsd: 0.0123,
      startedByChorus: true,
      projectPath: null,
      reasoningTokens: 3,
    });
    const middle = aRow({ messageKey: "m2", at: "2026-12-07T09:00:00.000Z" });

    store.upsertExternalUsage([newest, oldest, middle]);

    expect(store.listExternalUsage(null)).toEqual([oldest, middle, newest]);
  });

  it("replaces a row that has the same source and message key", () => {
    store.upsertExternalUsage([aRow({ outputTokens: 5 })]);
    store.upsertExternalUsage([aRow({ outputTokens: 20, reportedCostUsd: 0.5 })]);

    const rows = store.listExternalUsage(null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outputTokens).toBe(20);
    expect(rows[0]?.reportedCostUsd).toBe(0.5);
  });

  it("keeps rows with the same message key from different sources apart", () => {
    store.upsertExternalUsage([
      aRow({ source: "claude_code", messageKey: "same", outputTokens: 1 }),
      aRow({ source: "codex", messageKey: "same", outputTokens: 2 }),
    ]);

    const rows = store.listExternalUsage(null);
    expect(rows.map((row) => [row.source, row.outputTokens]).sort()).toEqual([
      ["claude_code", 1],
      ["codex", 2],
    ]);
  });

  it("returns only rows on or after the given time", () => {
    store.upsertExternalUsage([
      aRow({ messageKey: "before", at: "2026-12-06T23:59:59.999Z" }),
      aRow({ messageKey: "on", at: "2026-12-07T00:00:00.000Z" }),
      aRow({ messageKey: "after", at: "2026-12-07T00:00:01.000Z" }),
    ]);

    const rows = store.listExternalUsage("2026-12-07T00:00:00.000Z");
    expect(rows.map((row) => row.messageKey)).toEqual(["on", "after"]);
  });

  it("yields the listed rows one at a time, from the given time", () => {
    store.upsertExternalUsage([
      aRow({ messageKey: "before", at: "2026-12-06T23:59:59.999Z" }),
      aRow({ messageKey: "on", at: "2026-12-07T00:00:00.000Z" }),
      aRow({ messageKey: "after", at: "2026-12-07T00:00:01.000Z" }),
    ]);

    expect([...store.iterateExternalUsage(null)]).toEqual(store.listExternalUsage(null));
    const since = [...store.iterateExternalUsage("2026-12-07T00:00:00.000Z")];
    expect(since.map((row) => row.messageKey)).toEqual(["on", "after"]);
    expect(store.usageDataVersion()).toBe(1);
  });

  it("stores nothing and fails nothing for an empty list of rows", () => {
    store.upsertExternalUsage([]);
    expect(store.listExternalUsage(null)).toEqual([]);
  });

  it("writes no row of a batch when one row cannot be stored", () => {
    const broken = { ...aRow({ messageKey: "broken" }), inputTokens: Symbol("no") } as unknown;
    expect(() =>
      store.upsertExternalUsage([aRow({ messageKey: "good" }), broken as ExternalUsageRow]),
    ).toThrow();
    expect(store.listExternalUsage(null)).toEqual([]);
  });

  it("saves and returns a file cursor, and replaces it on the next save", () => {
    store.saveUsageFileCursor("claude_code", aCursor({ carry: '{"partial":true}' }));
    expect(store.getUsageFileCursor("claude_code", aCursor().path)).toEqual(
      aCursor({ carry: '{"partial":true}' }),
    );

    store.saveUsageFileCursor("claude_code", aCursor({ size: 4096, offset: 4096, carry: null }));
    expect(store.getUsageFileCursor("claude_code", aCursor().path)).toEqual(
      aCursor({ size: 4096, offset: 4096, carry: null }),
    );
  });

  it("returns null for a file with no cursor", () => {
    expect(store.getUsageFileCursor("claude_code", "C:/nowhere.jsonl")).toBeNull();
  });

  it("serves as the scan store: a row in two files is stored once, with the later counts", async () => {
    const reader: ExternalUsageReader = {
      source: "claude_code",
      listFiles: () => Promise.resolve(["a.jsonl", "b.jsonl"]),
      readFile: (path) =>
        Promise.resolve({
          rows: [aRow({ outputTokens: path === "a.jsonl" ? 5 : 20 })],
          cursor: aCursor({ path }),
          skippedLines: 0,
        }),
    };

    const [report] = await new ExternalUsageScanner({ readers: [reader], store }).scan();

    expect(report).toMatchObject({ filesRead: 2, filesFailed: 0, rowsWritten: 2 });
    expect(store.listExternalUsage(null).map((row) => row.outputTokens)).toEqual([20]);
    expect(store.getUsageFileCursor("claude_code", "a.jsonl")).toEqual(
      aCursor({ path: "a.jsonl" }),
    );
  });

  it("raises the usage data version on each usage writer and never on a reader", () => {
    expect(store.usageDataVersion()).toBe(0);

    store.upsertExternalUsage([aRow()]);
    expect(store.usageDataVersion()).toBe(1);

    store.transaction((tx) =>
      tx.putUsageRecord({
        id: "run-1",
        recordedAt: "2026-12-06T12:00:00.000Z",
        profileId: "p1",
        providerKind: "claude",
        model: "opus",
        threadId: "t1",
        runId: "run-1",
        inputTokens: 1,
        outputTokens: 2,
        cachedInputTokens: 0,
      }),
    );
    expect(store.usageDataVersion()).toBe(2);

    store.transaction((tx) => tx.pruneUsageRecords("2027-01-01T00:00:00.000Z"));
    expect(store.usageDataVersion()).toBe(3);

    store.recordProviderSession({
      source: "claude_code",
      sessionId: "session-1",
      threadId: "t1",
      at: "2026-12-06T12:00:00.000Z",
    });
    expect(store.usageDataVersion()).toBe(4);

    store.listExternalUsage(null);
    store.listUsageRecords("2026-01-01T00:00:00.000Z");
    store.listProviderSessionIds("claude_code");
    expect(store.usageDataVersion()).toBe(4);
  });

  it("keeps the cursor of the same path under different sources apart", () => {
    store.saveUsageFileCursor("claude_code", aCursor({ offset: 1 }));
    store.saveUsageFileCursor("codex", aCursor({ offset: 2 }));

    expect(store.getUsageFileCursor("claude_code", aCursor().path)?.offset).toBe(1);
    expect(store.getUsageFileCursor("codex", aCursor().path)?.offset).toBe(2);
  });
});

describe("file database external usage", () => {
  it("keeps usage rows and cursors after the store is reopened", () => {
    const backend = fileBackend();
    try {
      const first = backend.open();
      first.upsertExternalUsage([aRow()]);
      first.saveUsageFileCursor("claude_code", aCursor());
      backend.close(first);

      const second = backend.open();
      expect(second.listExternalUsage(null)).toEqual([aRow()]);
      expect(second.getUsageFileCursor("claude_code", aCursor().path)).toEqual(aCursor());
    } finally {
      backend.dispose();
    }
  });

  it("adds its later columns to a database without them and lets the previous build work on", () => {
    const backend = fileBackend();
    const withRaw = <T>(use: (raw: DatabaseSync) => T): T => {
      const raw = new DatabaseSync(backend.path);
      try {
        return use(raw);
      } finally {
        raw.close();
      }
    };
    const writeAsBefore = (key: string): void =>
      withRaw((raw) => {
        raw.exec(
          `INSERT INTO external_usage (source, message_key, session_id, at, model, project_path,
             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
             reported_cost_usd, started_by_chorus)
           VALUES ('claude_code', '${key}', 'session-1', '2026-12-06T12:00:00.000Z',
             'claude-sonnet-5-5', 'C:/work/example', 100, 5, 40, 10, 0, NULL, 0)`,
        );
      });
    try {
      withRaw((raw) => applyMigrations(raw));
      writeAsBefore("before");

      const store = backend.open();
      const split = aRow({ messageKey: "split", cacheWrite1hTokens: 7, inheritedTokens: 9 });
      store.upsertExternalUsage([split]);
      expect(store.listExternalUsage(null)).toEqual([aRow({ messageKey: "before" }), split]);
      backend.close(store);

      expect(withRaw(readSchemaVersion)).toBe(MIGRATIONS.length);
      writeAsBefore("older build");
      const again = backend.open();
      expect(again.listExternalUsage(null)).toHaveLength(3);
    } finally {
      backend.dispose();
    }
  });

  it("adds the two tables to a database from before external usage existed, keeping its rows", () => {
    const VERSION_BEFORE_EXTERNAL_USAGE = 4;
    const backend = fileBackend();
    try {
      const previous = MIGRATIONS.slice(0, VERSION_BEFORE_EXTERNAL_USAGE);
      const raw = new DatabaseSync(backend.path);
      try {
        applyMigrations(raw, previous);
        raw.exec(
          `INSERT INTO events (stream, at, type, payload_json)
           VALUES ('shell', '2026-12-06T12:00:00.000Z', 'project.upserted', '{}')`,
        );
        raw.exec(
          `INSERT INTO usage_records (id, recorded_at, profile_id, provider_kind, model, thread_id,
             run_id, input_tokens, output_tokens, cached_input_tokens)
           VALUES ('run-1', '2026-12-06T12:00:00.000Z', 'p', 'claude', 'opus', 't', 'run-1', 1, 2, 3)`,
        );
        const tables = raw
          .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'external_usage%'")
          .all();
        expect(tables).toEqual([]);
        expect(readSchemaVersion(raw)).toBe(VERSION_BEFORE_EXTERNAL_USAGE);
      } finally {
        raw.close();
      }

      const store = backend.open();
      expect(store.headSeq("shell")).toBe(1);
      expect(store.listUsageRecords("2026-12-01T00:00:00.000Z")).toHaveLength(1);
      store.upsertExternalUsage([aRow()]);
      expect(store.listExternalUsage(null)).toEqual([aRow()]);
      backend.close(store);

      const check = new DatabaseSync(backend.path);
      try {
        expect(readSchemaVersion(check)).toBe(MIGRATIONS.length);
      } finally {
        check.close();
      }
    } finally {
      backend.dispose();
    }
  });
});
