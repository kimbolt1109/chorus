import { describe, expect, it } from "vitest";

import type {
  ExternalUsageReader,
  ExternalUsageRow,
  ExternalUsageSource,
  UsageFileCursor,
  UsageFileRead,
} from "@/domain/usage/externalUsage.js";
import { ExternalUsageScanner, type UsageScanStore } from "@/domain/usage/externalUsageScanner.js";
import type { Logger } from "@/lib/logger.js";

function aRow(source: ExternalUsageSource, messageKey: string): ExternalUsageRow {
  return {
    source,
    sessionId: "session-1",
    messageKey,
    at: "2026-12-06T12:00:00.000Z",
    model: "model-a",
    projectPath: null,
    inputTokens: 1,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    reportedCostUsd: null,
    startedByChorus: false,
  };
}

function aCursor(path: string, offset: number): UsageFileCursor {
  return { path, size: offset, mtimeMs: 1000, offset, carry: null };
}

interface FakeFile {
  rows?: ExternalUsageRow[];
  skippedLines?: number;
  /** The new cursor offset; defaults to 100. */
  offset?: number;
  fails?: boolean;
}

interface FakeReaderHandle {
  reader: ExternalUsageReader;
  /** The cursor each readFile call received, in call order, as [path, cursor]. */
  received: Array<[string, UsageFileCursor | null]>;
  listCalls: () => number;
}

function fakeReader(
  source: ExternalUsageSource,
  files: Record<string, FakeFile>,
  options: { listFails?: boolean; gate?: Promise<void> } = {},
): FakeReaderHandle {
  const received: Array<[string, UsageFileCursor | null]> = [];
  let listCalls = 0;
  const reader: ExternalUsageReader = {
    source,
    async listFiles() {
      listCalls += 1;
      if (options.gate !== undefined) await options.gate;
      if (options.listFails === true) throw new Error("folder is gone");
      return Object.keys(files);
    },
    readFile(path, previous): Promise<UsageFileRead> {
      received.push([path, previous]);
      const file = files[path];
      if (file === undefined || file.fails === true) {
        return Promise.reject(new Error(`cannot read ${path}`));
      }
      return Promise.resolve({
        rows: file.rows ?? [],
        cursor: aCursor(path, file.offset ?? 100),
        skippedLines: file.skippedLines ?? 0,
      });
    },
  };
  return { reader, received, listCalls: () => listCalls };
}

interface MemoryStore extends UsageScanStore {
  rows: Map<string, ExternalUsageRow>;
  cursors: Map<string, UsageFileCursor>;
  upsertBatches: number[];
  /** Everything the store was asked to do, in order. */
  calls: string[];
  failNextUpsert: boolean;
}

function memoryStore(): MemoryStore {
  const store: MemoryStore = {
    rows: new Map(),
    cursors: new Map(),
    upsertBatches: [],
    calls: [],
    failNextUpsert: false,
    upsertExternalUsage(rows) {
      store.calls.push("upsert");
      if (store.failNextUpsert) {
        store.failNextUpsert = false;
        throw new Error("disk is full");
      }
      store.upsertBatches.push(rows.length);
      for (const row of rows) store.rows.set(`${row.source}|${row.messageKey}`, row);
    },
    getUsageFileCursor(source, path) {
      return store.cursors.get(`${source}|${path}`) ?? null;
    },
    saveUsageFileCursor(source, cursor) {
      store.calls.push("cursor");
      store.cursors.set(`${source}|${cursor.path}`, cursor);
    },
  };
  return store;
}

const SILENT_LOGGER: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function makeScanner(
  readers: ExternalUsageReader[],
  store: UsageScanStore,
  pause: () => Promise<void> = () => Promise.resolve(),
): ExternalUsageScanner {
  return new ExternalUsageScanner({ readers, store, pause, logger: SILENT_LOGGER });
}

describe("ExternalUsageScanner", () => {
  it("reads every listed file and stores its rows", async () => {
    const store = memoryStore();
    const reader = fakeReader("claude_code", {
      "a.jsonl": { rows: [aRow("claude_code", "a1"), aRow("claude_code", "a2")] },
      "b.jsonl": { rows: [aRow("claude_code", "b1")] },
    });

    const reports = await makeScanner([reader.reader], store).scan();

    expect(reports).toEqual([
      {
        source: "claude_code",
        filesListed: 2,
        filesRead: 2,
        filesFailed: 0,
        rowsWritten: 3,
        skippedLines: 0,
      },
    ]);
    expect([...store.rows.keys()].sort()).toEqual([
      "claude_code|a1",
      "claude_code|a2",
      "claude_code|b1",
    ]);
  });

  it("passes each file's saved cursor to the reader and saves the new one", async () => {
    const store = memoryStore();
    store.saveUsageFileCursor("codex", aCursor("old.jsonl", 40));
    store.calls.length = 0;
    const reader = fakeReader("codex", {
      "old.jsonl": { offset: 90 },
      "new.jsonl": { offset: 10 },
    });

    await makeScanner([reader.reader], store).scan();

    expect(reader.received).toEqual([
      ["old.jsonl", aCursor("old.jsonl", 40)],
      ["new.jsonl", null],
    ]);
    expect(store.getUsageFileCursor("codex", "old.jsonl")).toEqual(aCursor("old.jsonl", 90));
    expect(store.getUsageFileCursor("codex", "new.jsonl")).toEqual(aCursor("new.jsonl", 10));
  });

  it("keeps the cursors of different sources apart", async () => {
    const store = memoryStore();
    const first = fakeReader("claude_code", { "same.jsonl": { offset: 11 } });
    const second = fakeReader("codex", { "same.jsonl": { offset: 22 } });

    await makeScanner([first.reader, second.reader], store).scan();

    expect(store.getUsageFileCursor("claude_code", "same.jsonl")?.offset).toBe(11);
    expect(store.getUsageFileCursor("codex", "same.jsonl")?.offset).toBe(22);
  });

  it("saves the cursor after the rows, never before", async () => {
    const store = memoryStore();
    const reader = fakeReader("claude_code", {
      "a.jsonl": { rows: [aRow("claude_code", "a1")] },
      "b.jsonl": { rows: [aRow("claude_code", "b1")] },
    });
    store.failNextUpsert = true;

    const [report] = await makeScanner([reader.reader], store).scan();

    expect(store.getUsageFileCursor("claude_code", "a.jsonl")).toBeNull();
    expect(store.getUsageFileCursor("claude_code", "b.jsonl")).not.toBeNull();
    expect(store.calls).toEqual(["upsert", "upsert", "cursor"]);
    expect(report).toMatchObject({ filesRead: 1, filesFailed: 1, rowsWritten: 1 });
  });

  it("goes on when one file fails and reports it", async () => {
    const store = memoryStore();
    store.saveUsageFileCursor("claude_code", aCursor("b.jsonl", 7));
    const reader = fakeReader("claude_code", {
      "a.jsonl": { rows: [aRow("claude_code", "a1")] },
      "b.jsonl": { fails: true },
      "c.jsonl": { rows: [aRow("claude_code", "c1")] },
    });

    const [report] = await makeScanner([reader.reader], store).scan();

    expect(report).toMatchObject({
      filesListed: 3,
      filesRead: 2,
      filesFailed: 1,
      rowsWritten: 2,
    });
    expect(store.getUsageFileCursor("claude_code", "b.jsonl")).toEqual(aCursor("b.jsonl", 7));
    expect(store.rows.has("claude_code|c1")).toBe(true);
  });

  it("goes on when one reader's listing fails", async () => {
    const store = memoryStore();
    const broken = fakeReader("claude_code", {}, { listFails: true });
    const healthy = fakeReader("codex", { "x.jsonl": { rows: [aRow("codex", "x1")] } });

    const reports = await makeScanner([broken.reader, healthy.reader], store).scan();

    expect(reports.map((report) => [report.source, report.filesListed, report.filesRead])).toEqual([
      ["claude_code", 0, 0],
      ["codex", 1, 1],
    ]);
    expect(store.rows.has("codex|x1")).toBe(true);
  });

  it("writes rows in batches of at most 500", async () => {
    const store = memoryStore();
    const rows = Array.from({ length: 1201 }, (_, index) => aRow("claude_code", `m${index}`));
    const reader = fakeReader("claude_code", { "big.jsonl": { rows } });

    const [report] = await makeScanner([reader.reader], store).scan();

    expect(store.upsertBatches).toEqual([500, 500, 201]);
    expect(report?.rowsWritten).toBe(1201);
    expect(store.rows.size).toBe(1201);
  });

  it("writes nothing but still saves the cursor for a file with no rows", async () => {
    const store = memoryStore();
    const reader = fakeReader("claude_code", { "empty.jsonl": { offset: 55 } });

    const [report] = await makeScanner([reader.reader], store).scan();

    expect(store.upsertBatches).toEqual([]);
    expect(store.getUsageFileCursor("claude_code", "empty.jsonl")?.offset).toBe(55);
    expect(report).toMatchObject({ filesRead: 1, rowsWritten: 0 });
  });

  it("pauses between files", async () => {
    const store = memoryStore();
    let pauses = 0;
    const reader = fakeReader("claude_code", { "a.jsonl": {}, "b.jsonl": {}, "c.jsonl": {} });

    await makeScanner([reader.reader], store, () => {
      pauses += 1;
      return Promise.resolve();
    }).scan();

    expect(pauses).toBeGreaterThanOrEqual(2);
  });

  it("stops after the file it is reading when cancelled, and the next pass goes on from the saved cursors", async () => {
    const store = memoryStore();
    const claude = fakeReader("claude_code", { "a.jsonl": {}, "b.jsonl": {}, "c.jsonl": {} });
    const codex = fakeReader("codex", { "s.jsonl": {} });
    let scanner: ExternalUsageScanner | null = null;
    scanner = makeScanner([claude.reader, codex.reader], store, () => {
      scanner?.cancel();
      return Promise.resolve();
    });

    await scanner.scan();

    expect(claude.received.map(([path]) => path)).toEqual(["a.jsonl"]);
    expect(codex.listCalls()).toBe(0);
    expect(store.cursors.has("claude_code|a.jsonl")).toBe(true);

    const resumed = makeScanner([claude.reader, codex.reader], store);
    await resumed.scan();
    expect(claude.received.slice(1).map(([path]) => path)).toEqual([
      "a.jsonl",
      "b.jsonl",
      "c.jsonl",
    ]);
    expect(claude.received[1]?.[1]).toEqual(aCursor("a.jsonl", 100));
    expect(codex.listCalls()).toBe(1);
  });

  it("does nothing when cancelled with no pass running, so the next pass reads everything", async () => {
    const store = memoryStore();
    const reader = fakeReader("claude_code", { "a.jsonl": {}, "b.jsonl": {} });
    const scanner = makeScanner([reader.reader], store);

    scanner.cancel();
    await scanner.scan();

    expect(reader.received.map(([path]) => path)).toEqual(["a.jsonl", "b.jsonl"]);
  });

  it("returns the running pass when scan is called again before it ends", async () => {
    const store = memoryStore();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader = fakeReader(
      "claude_code",
      { "a.jsonl": { rows: [aRow("claude_code", "a1")] } },
      { gate },
    );
    const scanner = makeScanner([reader.reader], store);

    const first = scanner.scan();
    const second = scanner.scan();
    expect(second).toBe(first);
    release();
    await first;

    expect(reader.listCalls()).toBe(1);

    const third = scanner.scan();
    expect(third).not.toBe(first);
    await third;
    expect(reader.listCalls()).toBe(2);
  });

  it("adds skipped lines into the report", async () => {
    const store = memoryStore();
    const reader = fakeReader("claude_code", {
      "a.jsonl": { skippedLines: 2 },
      "b.jsonl": { skippedLines: 3 },
      "c.jsonl": { fails: true },
    });

    const [report] = await makeScanner([reader.reader], store).scan();

    expect(report?.skippedLines).toBe(5);
  });
});
