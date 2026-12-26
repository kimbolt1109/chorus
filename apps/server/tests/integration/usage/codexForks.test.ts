import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_PREFERENCES } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import { UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { CodexThreadTotalsReader } from "@/infrastructure/usage/codexThreadTotalsReader.js";
import { CodexUsageReader } from "@/infrastructure/usage/codexUsageReader.js";
import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { recordingLogger } from "@tests/support/loggers.js";

const PARENT = "019b0000-0000-7000-8000-000000000001";
const FORK_IDS = [2, 3, 4].map((n) => `019b0000-0000-7000-8000-00000000000${n}`);
const START = Date.parse("2026-12-01T10:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

function line(type: string, payload: object, atMs: number): string {
  return JSON.stringify({ timestamp: new Date(atMs).toISOString(), type, payload });
}

interface Counts {
  input: number;
  cached: number;
  output: number;
}

function tokenCount(total: Counts, last: Counts | null, atMs: number): string {
  const usage = (counts: Counts) => ({
    input_tokens: counts.input,
    cached_input_tokens: counts.cached,
    output_tokens: counts.output,
    reasoning_output_tokens: 0,
  });
  return line(
    "event_msg",
    {
      type: "token_count",
      info: { total_token_usage: usage(total), last_token_usage: last === null ? {} : usage(last) },
    },
    atMs,
  );
}

const meta = (id: string, atMs: number, extra: object = {}) =>
  line("session_meta", { id, cwd: "C:\\work", originator: "codex_cli_rs", ...extra }, atMs);
const ownSettings = (id: string, atMs: number) =>
  line("event_msg", { type: "thread_settings_applied", thread_id: id }, atMs);
/** The line Codex writes for each answer of the model, just before the new total. */
const usageRecord = (id: string, atMs: number) =>
  line("token_usage_record", { thread_id: id }, atMs);
const turnContext = (atMs: number) => line("turn_context", { model: "gpt-6.2-sol" }, atMs);

describe("forked Codex sessions in the usage summary (integration)", () => {
  let backend: StoreBackend;
  let store: Store;
  let codexHome: string;
  let service: UsageSummaryService;

  beforeEach(async () => {
    backend = fileBackend();
    store = backend.open();
    codexHome = await mkdtemp(join(tmpdir(), "chorus-codex-forks-"));
    service = new UsageSummaryService({
      store,
      scanner: new ExternalUsageScanner({
        readers: [new CodexUsageReader({ codexHome })],
        store,
        logger: recordingLogger().logger,
      }),
      getPreferences: () => DEFAULT_PREFERENCES,
      now: () => new Date("2026-12-09T12:00:00.000Z"),
      codexThreads: new CodexThreadTotalsReader({ codexHome }),
      logger: recordingLogger().logger,
    });
  });

  afterEach(async () => {
    backend.dispose();
    await rm(codexHome, { recursive: true, force: true });
  });

  async function writeRollout(id: string, lines: string[]): Promise<string> {
    const path = join(codexHome, "sessions", "2026", "12", "01", `rollout-${id}.jsonl`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, lines.map((text) => `${text}\n`).join(""));
    return path;
  }

  /** Codex's own list, where a thread's total is the last running total: the parent's included. */
  function writeThreadTotals(threads: ReadonlyArray<{ id: string; tokens: number }>): void {
    const db = new DatabaseSync(join(codexHome, "state_5.sqlite"));
    db.exec(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, model TEXT, cwd TEXT, tokens_used INTEGER)",
    );
    for (const { id, tokens } of threads) {
      db.prepare("INSERT INTO threads VALUES (?, '', ?, ?, 'gpt-6.2-sol', 'C:\\work', ?)").run(
        id,
        START / 1000,
        START / 1000,
        tokens,
      );
    }
    db.close();
  }

  const codexTotals = () => {
    const codex = service.summary({ range: "all" }).bySource.find((e) => e.source === "codex");
    return { tokens: codex?.amounts.totalTokens, sessions: codex?.sessions };
  };

  const parentLines = (atMs: (step: number) => number): string[] => [
    meta(PARENT, atMs(0)),
    turnContext(atMs(0)),
    ...Array.from({ length: 10 }, (_, index) => index + 1).map((step) =>
      tokenCount(
        { input: step * 200_000, cached: step * 150_000, output: step * 4_000 },
        null,
        atMs(step),
      ),
    ),
  ];

  /** One session of 2,040,000 tokens and three forks of it that each used 101,000 themselves. */
  async function writeCopiedForks(): Promise<string[]> {
    await writeRollout(
      PARENT,
      parentLines((step) => START + step * 60_000),
    );
    const paths: string[] = [];
    for (const [index, id] of FORK_IDS.entries()) {
      const at = START + (index + 2) * HOUR_MS;
      paths.push(
        await writeRollout(id, [
          meta(id, at, { forked_from_id: PARENT }),
          ...parentLines(() => at),
          ownSettings(id, at),
          turnContext(at),
          tokenCount({ input: 2_100_000, cached: 1_580_000, output: 41_000 }, null, at + 60_000),
        ]),
      );
    }
    writeThreadTotals([
      { id: PARENT, tokens: 2_040_000 },
      ...FORK_IDS.map((id) => ({ id, tokens: 2_141_000 })),
    ]);
    return paths;
  }

  it("counts a session once, however often it was forked", async () => {
    await writeCopiedForks();

    await service.rescan();

    expect(codexTotals()).toEqual({ tokens: 2_040_000 + 3 * 101_000, sessions: 4 });
  });

  it("corrects what an earlier version stored for the forks", async () => {
    const paths = await writeCopiedForks();
    await service.rescan();
    // As the earlier version left it: every copied line stored as use, and its own carried state.
    store.upsertExternalUsage(
      store.listExternalUsage(null).map((row) => {
        const { inheritedTokens = 0, ...stored } = row;
        return { ...stored, inputTokens: stored.inputTokens + inheritedTokens };
      }),
    );
    for (const path of paths) {
      const cursor = store.getUsageFileCursor("codex", path);
      if (cursor === null) throw new Error("the scan left no cursor");
      const carry = JSON.stringify({ sessionId: "s", cwd: null, model: null, last: null });
      store.saveUsageFileCursor("codex", { ...cursor, carry });
    }
    expect(codexTotals().tokens).toBe(8_463_000);

    await service.rescan();

    expect(codexTotals()).toEqual({ tokens: 2_343_000, sessions: 4 });
  });

  it("counts a fork that only refers to its parent by its own turns", async () => {
    const forkedAt = START + HOUR_MS;
    const [fork = "", unused = ""] = FORK_IDS;
    const base = { forked_from_id: PARENT, history_base: { thread_id: PARENT } };
    await writeRollout(PARENT, [
      meta(PARENT, START),
      turnContext(START),
      tokenCount({ input: 6_000, cached: 3_600, output: 60 }, null, START + 1_000),
    ]);
    await writeRollout(fork, [
      meta(fork, forkedAt, base),
      ownSettings(fork, forkedAt),
      turnContext(forkedAt),
      usageRecord(fork, forkedAt + 1_000),
      tokenCount(
        { input: 10_000, cached: 6_000, output: 100 },
        { input: 4_000, cached: 2_400, output: 40 },
        forkedAt + 1_000,
      ),
      usageRecord(fork, forkedAt + 2_000),
      tokenCount(
        { input: 15_000, cached: 9_000, output: 150 },
        { input: 5_000, cached: 3_000, output: 50 },
        forkedAt + 2_000,
      ),
    ]);
    await writeRollout(unused, [meta(unused, forkedAt, base), ownSettings(unused, forkedAt)]);
    writeThreadTotals([
      { id: PARENT, tokens: 6_060 },
      { id: fork, tokens: 15_150 },
      { id: unused, tokens: 0 },
    ]);

    await service.rescan();

    expect(codexTotals()).toEqual({ tokens: 6_060 + 9_090, sessions: 2 });
  });

  it("counts a fork whose first turn hit the usage limit by the turns that ran", async () => {
    const forkedAt = START + HOUR_MS;
    const [fork = "", waiting = ""] = FORK_IDS;
    const parentsLast = [
      { input: 6_000, cached: 3_600, output: 60 },
      { input: 3_000, cached: 1_800, output: 30 },
    ] as const;
    const limitedFork = (id: string) => [
      meta(id, forkedAt, { forked_from_id: PARENT, history_base: { thread_id: PARENT } }),
      ownSettings(id, forkedAt),
      turnContext(forkedAt),
      tokenCount(...parentsLast, forkedAt + 1_000),
    ];
    await writeRollout(PARENT, [
      meta(PARENT, START),
      turnContext(START),
      usageRecord(PARENT, START + 1_000),
      tokenCount(...parentsLast, START + 1_000),
    ]);
    await writeRollout(fork, [
      ...limitedFork(fork),
      usageRecord(fork, forkedAt + 5 * HOUR_MS),
      tokenCount(
        { input: 11_000, cached: 6_600, output: 110 },
        { input: 5_000, cached: 3_000, output: 50 },
        forkedAt + 5 * HOUR_MS,
      ),
    ]);
    await writeRollout(waiting, limitedFork(waiting));
    writeThreadTotals([
      { id: PARENT, tokens: 6_060 },
      { id: fork, tokens: 11_110 },
      { id: waiting, tokens: 6_060 },
    ]);

    await service.rescan();

    expect(codexTotals()).toEqual({ tokens: 6_060 + 5_050, sessions: 2 });
  });

  it("does not count a fork that has not been used as a session", async () => {
    const [fork = ""] = FORK_IDS;
    const forkedAt = START + HOUR_MS;
    await writeRollout(
      PARENT,
      parentLines((step) => START + step * 60_000),
    );
    await writeRollout(fork, [
      meta(fork, forkedAt, { forked_from_id: PARENT }),
      ...parentLines(() => forkedAt),
      ownSettings(fork, forkedAt),
    ]);
    writeThreadTotals([
      { id: PARENT, tokens: 2_040_000 },
      { id: fork, tokens: 2_040_000 },
    ]);

    await service.rescan();

    expect(codexTotals()).toEqual({ tokens: 2_040_000, sessions: 1 });
  });
});
