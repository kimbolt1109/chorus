import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PREFERENCES, UsageSummarySchema } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { ExternalUsageScanner } from "@/domain/usage/externalUsageScanner.js";
import { UsageSummaryService } from "@/domain/usage/usageSummaryService.js";
import { ClaudeCodeUsageReader } from "@/infrastructure/usage/claudeCodeUsageReader.js";
import { ClaudeStatsCacheReader } from "@/infrastructure/usage/claudeStatsCacheReader.js";
import { fileBackend, type StoreBackend } from "@tests/support/backends.js";
import { recordingLogger } from "@tests/support/loggers.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");

function claudeRow(id: string, usage: Record<string, number>): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    sessionId: "claude-session-1",
    cwd: "C:\\work\\demo",
    requestId: `req-${id}`,
    message: { id: `msg-${id}`, model: "demo-claude", usage },
  });
}

function statsCache(lifetimeInput: number, totalSessions?: number): string {
  return JSON.stringify({
    version: 5,
    totalSessions,
    lastComputedDate: "2026-12-08",
    dailyModelTokensVersion: 5,
    dailyModelTokens: [{ date: "2026-11-01", tokensByModel: { "demo-claude": 999 } }],
    modelUsage: {
      "demo-claude": {
        inputTokens: lifetimeInput,
        outputTokens: 200,
        cacheReadInputTokens: 1000,
        cacheCreationInputTokens: 500,
      },
    },
    firstSessionDate: "2026-05-19T12:00:00.000Z",
  });
}

describe("Claude Code's older history in the usage summary (integration)", () => {
  let backend: StoreBackend;
  let store: Store;
  let claudeDir: string;
  let service: UsageSummaryService;

  beforeEach(async () => {
    backend = fileBackend();
    store = backend.open();
    claudeDir = await mkdtemp(join(tmpdir(), "chorus-usage-lifetime-"));
    const transcript = join(claudeDir, "projects", "demo", "claude-session-1.jsonl");
    await mkdir(join(transcript, ".."), { recursive: true });
    await writeFile(
      transcript,
      [
        claudeRow("1", {
          input_tokens: 10,
          output_tokens: 20,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 40,
        }),
        claudeRow("2", { input_tokens: 5, output_tokens: 15, cache_read_input_tokens: 100 }),
      ]
        .map((line) => `${line}\n`)
        .join(""),
    );
    await writeFile(join(claudeDir, "stats-cache.json"), statsCache(100));

    service = new UsageSummaryService({
      store,
      scanner: new ExternalUsageScanner({
        readers: [new ClaudeCodeUsageReader({ configDir: claudeDir })],
        store,
        logger: recordingLogger().logger,
      }),
      getPreferences: () => DEFAULT_PREFERENCES,
      now: () => NOW,
      claudeLifetime: new ClaudeStatsCacheReader({ configDir: claudeDir }),
      logger: recordingLogger().logger,
    });
  });

  afterEach(async () => {
    backend.dispose();
    await rm(claudeDir, { recursive: true, force: true });
  });

  it("holds the lifetime totals before any transcript has been read", () => {
    const summary = service.summary({ range: "all" });

    expect(summary.totals.totalTokens).toBe(1800);
    expect(summary.bySource.map((entry) => entry.source)).toEqual(["claude_code"]);
    expect(summary.bySource[0]?.coverage.detail).toBe("daily_summary");
  });

  it("adds the lifetime minus the stored rows to the rows, so the all-time total is the lifetime", async () => {
    await service.rescan();

    const summary = service.summary({ range: "all" });

    expect(UsageSummarySchema.parse(summary)).toEqual(summary);
    expect(summary.totals).toMatchObject({
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 1000,
      cacheWriteTokens: 500,
      totalTokens: 1800,
      sessions: 1,
    });
    // The 12-01 rows (490 tokens) are drawn by kind; the day only the cache knows is a total.
    expect(summary.byDay.map((day) => [day.date, day.bySource.claude_code?.totalTokens])).toEqual([
      ["2026-11-01", 999],
      ["2026-12-01", 490],
    ]);
    expect(summary.byDay[0]?.bySource.claude_code?.inputTokens).toBe(0);
    const { coverage } = summary.bySource[0] ?? {};
    expect(coverage?.detail).toBe("daily_summary");
    expect(coverage?.since).toMatch(/^2026-05-(19|20)$/);
    expect(coverage?.note).toBe(
      "Includes 1.3k tokens from before Dec 1 that Claude Code has since deleted, taken from its own totals: the daily total for Nov 1 and one lump before that, with no per-message detail.",
    );
  });

  it("counts Claude Code's own session total in the all-time range, and in no other", async () => {
    await writeFile(join(claudeDir, "stats-cache.json"), statsCache(100, 149));
    await service.rescan();

    const all = service.summary({ range: "all" });
    const thirty = service.summary({ range: "30d" });

    expect(all.bySource[0]?.sessions).toBe(149);
    expect(all.totals.sessions).toBe(149);
    expect(thirty.bySource[0]?.sessions).toBe(1);
    expect(thirty.totals.sessions).toBe(1);
    expect(() => UsageSummarySchema.parse(all)).not.toThrow();
  });

  it("draws the day only the cache knows in a window that holds it, as a total", async () => {
    await service.rescan();

    const ninety = service.summary({ range: "90d" });
    const thirty = service.summary({ range: "30d" });

    expect(ninety.totals).toMatchObject({ inputTokens: 15, totalTokens: 490 + 999 });
    expect(ninety.bySource[0]?.coverage.detail).toBe("daily_summary");
    expect(thirty.totals.totalTokens).toBe(490);
    expect(thirty.bySource[0]?.coverage).toMatchObject({ detail: "per_message", note: null });
    expect(() => UsageSummarySchema.parse(ninety)).not.toThrow();
    expect(() => UsageSummarySchema.parse(thirty)).not.toThrow();
  });

  it("reads the cache again after it changes, and counts nothing for it once it is gone", async () => {
    await service.rescan();

    await writeFile(join(claudeDir, "stats-cache.json"), statsCache(10_100));
    expect(service.summary({ range: "all" }).totals.inputTokens).toBe(10_100);

    await rm(join(claudeDir, "stats-cache.json"));
    const summary = service.summary({ range: "all" });
    expect(summary.totals.totalTokens).toBe(490);
    expect(summary.bySource[0]?.coverage.detail).toBe("per_message");
  });
});
