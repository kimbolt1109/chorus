import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_PREFERENCES, UsageSummarySchema } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import { UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { CodexThreadTotalsReader } from "@/infrastructure/usage/codexThreadTotalsReader.js";
import { CodexUsageReader } from "@/infrastructure/usage/codexUsageReader.js";
import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { recordingLogger } from "@tests/support/loggers.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const WITH_FILE = "019b0000-0000-7000-8000-00000000f11e";
const WITHOUT_FILE = "019b0000-0000-7000-8000-00000000dead";

const meta = JSON.stringify({
  timestamp: "2026-12-01T09:00:00.000Z",
  type: "session_meta",
  payload: { id: WITH_FILE, cwd: "C:\\work\\demo", originator: "codex-tui" },
});
const model = JSON.stringify({
  timestamp: "2026-12-01T09:00:01.000Z",
  type: "turn_context",
  payload: { model: "gpt-6.2-sol" },
});

function totals(input: number, cached: number, output: number): string {
  return JSON.stringify({
    timestamp: "2026-12-01T09:00:05.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: output,
          reasoning_output_tokens: 0,
        },
      },
    },
  });
}

describe("Codex's own per-thread totals in the usage summary (integration)", () => {
  let backend: StoreBackend;
  let store: Store;
  let codexHome: string;
  let service: UsageSummaryService;

  function insertThread(
    db: DatabaseSync,
    id: string,
    createdAt: number,
    tokens: number,
    cwd: string,
  ): void {
    db.prepare(
      "INSERT INTO threads (id, rollout_path, created_at, updated_at, model, cwd, tokens_used) VALUES (?, '', ?, ?, 'gpt-6.2-sol', ?, ?)",
    ).run(id, createdAt, createdAt + 60, cwd, tokens);
  }

  beforeEach(async () => {
    backend = fileBackend();
    store = backend.open();
    codexHome = await mkdtemp(join(tmpdir(), "chorus-codex-threads-"));

    // One rollout file, kept: its session id is the thread id, and its final total is 1000 input
    // with 600 of it cached, and 50 output, so 1050 in all.
    const rollout = join(codexHome, "sessions", "2026", "12", "01", `rollout-${WITH_FILE}.jsonl`);
    await mkdir(join(rollout, ".."), { recursive: true });
    await writeFile(
      rollout,
      [meta, model, totals(400, 100, 20), totals(1000, 600, 50)]
        .map((line) => `${line}\n`)
        .join(""),
    );

    // Codex's own list: the thread that has the file, and one whose file Codex deleted.
    const db = new DatabaseSync(join(codexHome, "state_5.sqlite"));
    db.exec(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, model TEXT, cwd TEXT, tokens_used INTEGER)",
    );
    insertThread(
      db,
      WITH_FILE,
      Date.parse("2026-12-01T09:00:00.000Z") / 1000,
      1050,
      "C:\\work\\demo",
    );
    insertThread(
      db,
      WITHOUT_FILE,
      Date.parse("2026-10-05T09:00:00.000Z") / 1000,
      5_000_000,
      "C:\\work\\old",
    );
    db.close();

    service = new UsageSummaryService({
      store,
      scanner: new ExternalUsageScanner({
        readers: [new CodexUsageReader({ codexHome })],
        store,
        logger: recordingLogger().logger,
      }),
      getPreferences: () => DEFAULT_PREFERENCES,
      now: () => NOW,
      codexThreads: new CodexThreadTotalsReader({ codexHome }),
      logger: recordingLogger().logger,
    });
  });

  afterEach(async () => {
    backend.dispose();
    await rm(codexHome, { recursive: true, force: true });
  });

  it("matches a rollout file to its thread by id, so the thread it covers adds nothing", async () => {
    await service.rescan();

    const summary = service.summary({ range: "all" });

    const codex = summary.bySource.find((entry) => entry.source === "codex");
    expect(store.listExternalUsage(null).every((row) => row.sessionId === WITH_FILE)).toBe(true);
    // The file's 1050 (400 fresh input, 600 cache read, 50 output) plus the other thread's 5,000,000.
    expect(codex?.amounts).toMatchObject({
      inputTokens: 400,
      cacheReadTokens: 600,
      outputTokens: 50,
      totalTokens: 5_001_050,
    });
    expect(codex?.sessions).toBe(2);
    expect(summary.totals.sessions).toBe(2);
  });

  it("counts the thread with no file on the day it began, in the model and folder Codex gives it", async () => {
    await service.rescan();

    const summary = service.summary({ range: "all" });

    expect(summary.byDay.map((day) => day.bySource.codex?.totalTokens)).toEqual([5_000_000, 1050]);
    expect(summary.byProject.map((entry) => [entry.path, entry.amounts.totalTokens])).toEqual([
      ["C:\\work\\old", 5_000_000],
      ["C:\\work\\demo", 1050],
    ]);
    expect(summary.bySource[0]?.coverage).toMatchObject({ detail: "daily_summary" });
    expect(summary.bySource[0]?.coverage.note).toContain("Includes 5m tokens from 1 thread");
    expect(UsageSummarySchema.parse(summary)).toEqual(summary);
  });

  it("leaves a window without the thread to the rows alone", async () => {
    await service.rescan();

    const summary = service.summary({ range: "30d" });

    expect(summary.totals.totalTokens).toBe(1050);
    expect(summary.bySource[0]?.coverage).toMatchObject({ detail: "per_message", note: null });
  });

  it("is the same total before and after the rollout file is deleted", async () => {
    await service.rescan();
    const before = service.summary({ range: "all" }).totals.totalTokens;

    // Codex deletes the file; Uriel keeps the rows it already read, and the thread list is the same.
    await rm(join(codexHome, "sessions"), { recursive: true, force: true });
    await service.rescan();

    expect(service.summary({ range: "all" }).totals.totalTokens).toBe(before);
  });
});
