import { UsageSummarySchema, type ModelPrice } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { CodexThread } from "@/domain/usage/codexThreadTotals.js";
import type { ExternalUsageRow, ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import { summarizeUsage, type UsageSummaryInput } from "@/domain/usage/usageSummary.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);
/** Seoul: UTC+9, so local midnight is 15:00 UTC the day before. */
const seoulDay = (at: Date): string =>
  new Date(at.getTime() + 9 * HOUR_MS).toISOString().slice(0, 10);

const PRICE: ModelPrice = { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2 };
const PRICED = "priced-model";
const UNPRICED = "made-up-model-9";

let counter = 0;

function ago(ms: number): number {
  return NOW.getTime() - ms;
}

function row(overrides: Partial<ExternalUsageRow> = {}): ExternalUsageRow {
  counter += 1;
  return {
    source: "codex",
    sessionId: "t1",
    messageKey: `m${counter}`,
    at: new Date(ago(HOUR_MS)).toISOString(),
    model: UNPRICED,
    projectPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    reportedCostUsd: null,
    startedByChorus: false,
    ...overrides,
  };
}

function thread(overrides: Partial<CodexThread> = {}): CodexThread {
  counter += 1;
  return {
    id: `thread-${counter}`,
    createdAtMs: ago(2 * DAY_MS),
    updatedAtMs: ago(DAY_MS),
    model: UNPRICED,
    cwd: null,
    tokens: 1000,
    ...overrides,
  };
}

function noSessions(): Record<ExternalUsageSource, ReadonlySet<string>> {
  return { claude_code: new Set(), codex: new Set(), opencode: new Set() };
}

function input(overrides: Partial<UsageSummaryInput> = {}): UsageSummaryInput {
  return {
    range: "all",
    now: NOW,
    rows: [],
    chorusRecords: [],
    chorusSessionIds: noSessions(),
    ledgerSince: null,
    customPrices: { [PRICED]: PRICE },
    projects: [],
    lastReadAt: {},
    scan: { running: false, lastFinishedAt: null },
    dayOf: utcDay,
    ...overrides,
  };
}

function codexOf(summary: ReturnType<typeof summarizeUsage>) {
  return summary.bySource.find((entry) => entry.source === "codex");
}

describe("summarizeUsage with Codex's own per-thread totals: what is added", () => {
  it("changes nothing when there are no thread totals", () => {
    const rows = [row({ inputTokens: 10, outputTokens: 5 })];
    const plain = summarizeUsage(input({ rows }));

    expect(summarizeUsage(input({ rows, codexThreads: null }))).toEqual(plain);
    expect(summarizeUsage(input({ rows, codexThreads: [] }))).toEqual(plain);
    expect(codexOf(plain)?.coverage.detail).toBe("per_message");
  });

  it("adds a thread that has no rows as a total with no split, and counts it as a session", () => {
    const summary = summarizeUsage(
      input({
        codexThreads: [
          thread({
            id: "gone",
            tokens: 5000,
            model: "gpt-6.1-sol",
            cwd: "C:\\work\\demo",
            createdAtMs: Date.parse("2026-11-20T10:00:00.000Z"),
          }),
        ],
      }),
    );

    expect(summary.totals).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 5000,
      valueUsd: null,
      sessions: 1,
      activeDays: 1,
    });
    expect(codexOf(summary)).toMatchObject({ sessions: 1, amounts: { totalTokens: 5000 } });
    expect(summary.byDay).toEqual([
      expect.objectContaining({ date: "2026-11-20", bySource: expect.any(Object) }),
    ]);
    expect(summary.byDay[0]?.bySource.codex?.totalTokens).toBe(5000);
    expect(summary.byModel).toEqual([
      expect.objectContaining({ source: "codex", model: "gpt-6.1-sol" }),
    ]);
    expect(summary.byModel[0]?.amounts.totalTokens).toBe(5000);
    expect(summary.byProject).toEqual([
      expect.objectContaining({ path: "C:\\work\\demo", projectId: null }),
    ]);
    expect(summary.byProject[0]?.amounts.totalTokens).toBe(5000);
  });

  it("names the project of the thread's folder as a Chorus project when one matches", () => {
    const summary = summarizeUsage(
      input({
        projects: [{ id: "p1", path: "C:\\work\\demo" }],
        codexThreads: [thread({ cwd: "C:\\work\\demo\\src" })],
      }),
    );

    expect(summary.byProject[0]?.projectId).toBe("p1");
  });

  it("adds nothing for a thread whose rows already cover it, or more than it", () => {
    const rows = [
      row({ sessionId: "covered", inputTokens: 300, outputTokens: 100, cacheReadTokens: 600 }),
      row({ sessionId: "over", inputTokens: 5000 }),
    ];
    const plain = summarizeUsage(input({ rows }));

    const summary = summarizeUsage(
      input({
        rows,
        codexThreads: [
          thread({ id: "covered", tokens: 1000 }),
          thread({ id: "over", tokens: 4000 }),
        ],
      }),
    );

    expect(summary).toEqual(plain);
  });

  it("adds only what the rows lack for a thread they cover in part, with no new session", () => {
    const rows = [row({ sessionId: "part", inputTokens: 300, cacheReadTokens: 100 })];

    const summary = summarizeUsage(
      input({ rows, codexThreads: [thread({ id: "part", tokens: 1000 })] }),
    );

    expect(summary.totals).toMatchObject({
      inputTokens: 300,
      cacheReadTokens: 100,
      totalTokens: 1000,
      sessions: 1,
    });
  });

  it("takes off the rows of every message of the thread, in any range, and only Codex's", () => {
    const rows = [
      row({ sessionId: "t", at: new Date(ago(200 * DAY_MS)).toISOString(), inputTokens: 100 }),
      row({ sessionId: "t", inputTokens: 200 }),
      row({ source: "claude_code", sessionId: "t", inputTokens: 5000 }),
    ];

    const summary = summarizeUsage(
      input({ range: "30d", rows, codexThreads: [thread({ id: "t", tokens: 1000 })] }),
    );

    // 700 are missing whatever the window, but the thread began two days ago, inside it.
    expect(codexOf(summary)?.amounts.totalTokens).toBe(200 + 700);
  });

  it("counts a thread once even when it is listed twice", () => {
    const summary = summarizeUsage(
      input({
        codexThreads: [thread({ id: "dup", tokens: 700 }), thread({ id: "dup", tokens: 700 })],
      }),
    );

    expect(summary.totals.totalTokens).toBe(700);
    expect(summary.totals.sessions).toBe(1);
  });

  it("adds the threads' totals to the totals of the stored rows", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "has-rows", inputTokens: 400 })],
        codexThreads: [
          thread({ id: "has-rows", tokens: 400 }),
          thread({ id: "a", tokens: 1000 }),
          thread({ id: "b", tokens: 2000 }),
        ],
      }),
    );

    expect(summary.totals).toMatchObject({ totalTokens: 3400, inputTokens: 400, sessions: 3 });
  });

  it("reads a thread with no model as unknown and no folder as no project", () => {
    const summary = summarizeUsage(
      input({ codexThreads: [thread({ model: null, cwd: null, tokens: 5 })] }),
    );

    expect(summary.byModel[0]?.model).toBe("unknown");
    expect(summary.byProject).toEqual([]);
  });

  it("counts a thread as via Chorus only when the ledger has its session", () => {
    const summary = summarizeUsage(
      input({
        chorusSessionIds: { ...noSessions(), codex: new Set(["ours"]) },
        codexThreads: [thread({ id: "ours", tokens: 300 }), thread({ id: "theirs", tokens: 700 })],
      }),
    );

    expect(summary.totals.viaChorus.totalTokens).toBe(300);
    expect(codexOf(summary)?.viaChorus.totalTokens).toBe(300);
  });
});

describe("summarizeUsage with Codex's own per-thread totals: ranges", () => {
  const threads = [
    thread({ id: "today", createdAtMs: ago(HOUR_MS), tokens: 1 }),
    thread({ id: "three-days", createdAtMs: ago(3 * DAY_MS), tokens: 10 }),
    thread({ id: "twenty", createdAtMs: ago(20 * DAY_MS), tokens: 100 }),
    thread({ id: "sixty", createdAtMs: ago(60 * DAY_MS), tokens: 1000 }),
    thread({ id: "year", createdAtMs: ago(365 * DAY_MS), tokens: 10_000 }),
  ];

  it.each([
    ["today", 1],
    ["7d", 11],
    ["30d", 111],
    ["90d", 1111],
    ["all", 11_111],
  ] as const)("counts the threads that began inside the %s range", (range, total) => {
    expect(summarizeUsage(input({ range, codexThreads: threads })).totals.totalTokens).toBe(total);
  });

  it("counts a thread on the local day it began, so a thread either side of midnight splits", () => {
    const summary = summarizeUsage(
      input({
        dayOf: seoulDay,
        codexThreads: [
          // 23:59 and 00:01 in Seoul either side of the 4th.
          thread({ createdAtMs: Date.parse("2026-12-04T14:59:00.000Z"), tokens: 1 }),
          thread({ createdAtMs: Date.parse("2026-12-04T15:01:00.000Z"), tokens: 2 }),
        ],
      }),
    );

    expect(summary.byDay.map((day) => [day.date, day.bySource.codex?.totalTokens])).toEqual([
      ["2026-12-04", 1],
      ["2026-12-05", 2],
    ]);
    expect(summary.totals.activeDays).toBe(2);
  });

  it("puts the tokens of a thread on the day it began, not the days its rows are on", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "t", at: new Date(ago(HOUR_MS)).toISOString(), inputTokens: 100 })],
        codexThreads: [thread({ id: "t", tokens: 600, createdAtMs: ago(10 * DAY_MS) })],
      }),
    );

    expect(summary.byDay.map((day) => day.bySource.codex?.totalTokens)).toEqual([500, 100]);
  });
});

describe("summarizeUsage with Codex's own per-thread totals: price and value", () => {
  it("leaves the value of a tool at the value of its rows, with no value for the totals", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "a", model: PRICED, inputTokens: 1_000_000 })],
        codexThreads: [thread({ id: "b", model: PRICED, tokens: 9_000_000 })],
      }),
    );

    expect(summary.totals.totalTokens).toBe(10_000_000);
    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
    expect(codexOf(summary)?.amounts.valueUsd).toBeCloseTo(2, 10);
    expect(summary.byModel[0]?.amounts.valueUsd).toBeCloseTo(2, 10);
  });

  it("does not list a model as unpriced for a thread total alone", () => {
    const summary = summarizeUsage(
      input({
        codexThreads: [
          thread({ model: PRICED, tokens: 5000 }),
          thread({ model: "gpt-6.2-sol", tokens: 6000 }),
          thread({ model: UNPRICED, tokens: 7000 }),
        ],
      }),
    );

    // A price could not value tokens with no split, so none of the three is offered one.
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.totals.valueUsd).toBeNull();
  });

  it("still lists a model unpriced when its rows have no price", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "a", model: UNPRICED, inputTokens: 10 })],
        codexThreads: [thread({ model: UNPRICED, tokens: 5000 })],
      }),
    );

    expect(summary.unpricedModels).toEqual([UNPRICED]);
  });

  it("does not list a priced model unpriced because its thread has no split", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "a", model: PRICED, inputTokens: 10 })],
        codexThreads: [thread({ model: PRICED, tokens: 5000 })],
      }),
    );

    expect(summary.unpricedModels).toEqual([]);
  });
});

describe("summarizeUsage with Codex's own per-thread totals: coverage", () => {
  it("says the tool has daily totals, from the first thread, with a plain note", () => {
    const summary = summarizeUsage(
      input({
        ledgerSince: "2026-12-01T00:00:00.000Z",
        lastReadAt: { codex: "2026-12-09T11:00:00.000Z" },
        rows: [row({ sessionId: "has-rows", at: "2026-12-05T10:00:00.000Z", inputTokens: 5 })],
        codexThreads: [
          thread({
            id: "a",
            createdAtMs: Date.parse("2026-10-02T10:00:00.000Z"),
            tokens: 3_000_000_000,
          }),
          thread({
            id: "b",
            createdAtMs: Date.parse("2026-11-03T10:00:00.000Z"),
            tokens: 2_300_000_000,
          }),
        ],
      }),
    );

    expect(codexOf(summary)?.coverage).toEqual({
      since: "2026-10-02",
      lastReadAt: "2026-12-09T11:00:00.000Z",
      detail: "daily_summary",
      viaChorusExactSince: "2026-12-01T00:00:00.000Z",
      note: "Includes 5.3b tokens from 2 threads whose records Codex has since deleted or cut short, taken from its own per-thread totals and counted on the day each thread began: no input, output or cache split and no dollar value.",
    });
  });

  it("begins at the oldest stored row when it is older than every thread", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ sessionId: "r", at: "2026-09-01T10:00:00.000Z", inputTokens: 5 })],
        codexThreads: [thread({ createdAtMs: Date.parse("2026-11-03T10:00:00.000Z") })],
      }),
    );

    expect(codexOf(summary)?.coverage.since).toBe("2026-09-01");
  });

  it("uses the singular for one thread", () => {
    const summary = summarizeUsage(input({ codexThreads: [thread({ tokens: 950 })] }));

    expect(codexOf(summary)?.coverage.note).toContain("Includes 950 tokens from 1 thread whose");
  });

  it("describes only the threads inside the range", () => {
    const summary = summarizeUsage(
      input({
        range: "30d",
        codexThreads: [
          thread({ createdAtMs: ago(3 * DAY_MS), tokens: 2000 }),
          thread({ createdAtMs: ago(60 * DAY_MS), tokens: 900_000 }),
        ],
      }),
    );

    expect(codexOf(summary)?.coverage.note).toContain("Includes 2k tokens from 1 thread");
  });

  it("keeps per-message coverage when no thread adds anything in the range", () => {
    const summary = summarizeUsage(
      input({
        range: "7d",
        rows: [row({ inputTokens: 5 })],
        codexThreads: [thread({ createdAtMs: ago(60 * DAY_MS), tokens: 900 })],
      }),
    );

    expect(codexOf(summary)?.coverage).toMatchObject({ detail: "per_message", note: null });
  });

  it("leaves the other tools' coverage alone and states each tool's own history", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "opencode", sessionId: "o", inputTokens: 5 }),
          row({ source: "claude_code", sessionId: "c", model: "m1", inputTokens: 5 }),
        ],
        lifetime: {
          computedThrough: "2026-12-08",
          byModel: { m1: { input: 500, output: 0, cacheRead: 0, cacheWrite: 0 } },
          daily: [],
          firstSessionDate: null,
          totalSessions: null,
        },
        codexThreads: [thread({ tokens: 4000 })],
      }),
    );

    const details = Object.fromEntries(
      summary.bySource.map((entry) => [entry.source, entry.coverage.detail]),
    );
    expect(details).toEqual({
      claude_code: "daily_summary",
      codex: "daily_summary",
      opencode: "per_message",
    });
    expect(claudeNote(summary)).toContain("Claude Code has since deleted");
    expect(codexOf(summary)?.coverage.note).toContain("Codex has since deleted");
    // Claude Code: its 500 and the stored 5. Codex: its thread's 4000. OpenCode: its 5.
    expect(summary.totals.totalTokens).toBe(500 + 5 + 4000 + 5);
  });

  it("passes the contract's schema in every range", () => {
    const threads = [
      thread({ id: "a", tokens: 5000, cwd: "C:\\work\\demo" }),
      thread({ id: "b", createdAtMs: ago(100 * DAY_MS), tokens: 700 }),
    ];
    const rows = [row({ sessionId: "a", inputTokens: 40, cacheReadTokens: 60 })];

    for (const range of ["today", "7d", "30d", "90d", "all"] as const) {
      const summary = summarizeUsage(input({ range, rows, codexThreads: threads }));
      expect(() => UsageSummarySchema.parse(summary), range).not.toThrow();
    }
  });
});

function claudeNote(summary: ReturnType<typeof summarizeUsage>): string | null | undefined {
  return summary.bySource.find((entry) => entry.source === "claude_code")?.coverage.note;
}
