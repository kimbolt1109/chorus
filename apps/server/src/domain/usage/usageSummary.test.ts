import { UsageSummarySchema, type ModelPrice } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { UsageRecord } from "@/domain/persistence/store.js";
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

function ago(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

function row(overrides: Partial<ExternalUsageRow> = {}): ExternalUsageRow {
  counter += 1;
  return {
    source: "claude_code",
    sessionId: "s1",
    messageKey: `m${counter}`,
    at: ago(HOUR_MS),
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

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  counter += 1;
  return {
    id: `r${counter}`,
    recordedAt: ago(HOUR_MS),
    profileId: "agy",
    providerKind: "acp",
    model: "gemini-4-neon-high",
    threadId: "t1",
    runId: `run${counter}`,
    inputTokens: 100,
    outputTokens: 7,
    cachedInputTokens: 30,
    ...overrides,
  };
}

function noSessions(): Record<ExternalUsageSource, ReadonlySet<string>> {
  return { claude_code: new Set(), codex: new Set(), opencode: new Set() };
}

function input(overrides: Partial<UsageSummaryInput> = {}): UsageSummaryInput {
  return {
    range: "7d",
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

describe("summarizeUsage ranges", () => {
  it("returns an empty, valid summary when there are no rows", () => {
    const summary = summarizeUsage(
      input({ scan: { running: true, lastFinishedAt: "2026-12-09" } }),
    );

    expect(summary.range).toBe("7d");
    expect(summary.generatedAt).toBe(NOW.toISOString());
    expect(summary.totals).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      valueUsd: null,
      sessions: 0,
      activeDays: 0,
      viaChorus: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        valueUsd: null,
      },
    });
    expect(summary.bySource).toEqual([]);
    expect(summary.byDay).toEqual([]);
    expect(summary.byModel).toEqual([]);
    expect(summary.byProject).toEqual([]);
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.scan).toEqual({ running: true, lastFinishedAt: "2026-12-09" });
    expect(() => UsageSummarySchema.parse(summary)).not.toThrow();
  });

  it("counts a row inside the range and leaves out one before it", () => {
    const summary = summarizeUsage(
      input({
        range: "7d",
        rows: [
          row({ at: ago(6 * DAY_MS), inputTokens: 10 }),
          row({ at: ago(8 * DAY_MS), inputTokens: 1000 }),
        ],
      }),
    );

    expect(summary.totals.inputTokens).toBe(10);
  });

  it("counts a row exactly on the start of the range", () => {
    const summary = summarizeUsage(
      input({ range: "30d", rows: [row({ at: ago(30 * DAY_MS), inputTokens: 4 })] }),
    );

    expect(summary.totals.inputTokens).toBe(4);
  });

  it.each([
    ["30d", 29, 31],
    ["90d", 89, 91],
  ] as const)("looks back %s from now", (range, insideDays, outsideDays) => {
    const summary = summarizeUsage(
      input({
        range,
        rows: [
          row({ at: ago(insideDays * DAY_MS), inputTokens: 1 }),
          row({ at: ago(outsideDays * DAY_MS), inputTokens: 100 }),
        ],
      }),
    );

    expect(summary.totals.inputTokens).toBe(1);
  });

  it("counts every row for the all range", () => {
    const summary = summarizeUsage(
      input({
        range: "all",
        rows: [
          row({ at: ago(2000 * DAY_MS), inputTokens: 1 }),
          row({ at: ago(HOUR_MS), inputTokens: 2 }),
        ],
      }),
    );

    expect(summary.totals.inputTokens).toBe(3);
  });

  it("starts today at local midnight", () => {
    // Seoul is UTC+9: now (2026-12-09T12:00Z) is 21:00 on the 9th; local midnight was 15:00Z.
    const summary = summarizeUsage(
      input({
        range: "today",
        dayOf: seoulDay,
        rows: [
          row({ at: "2026-12-08T15:30:00.000Z", inputTokens: 5 }),
          row({ at: "2026-12-08T14:30:00.000Z", inputTokens: 700 }),
        ],
      }),
    );

    expect(summary.totals.inputTokens).toBe(5);
    expect(summary.byDay.map((day) => day.date)).toEqual(["2026-12-09"]);
  });

  it("counts a row dated after now, because the range only has a start", () => {
    const summary = summarizeUsage(
      input({ range: "today", rows: [row({ at: "2026-12-10T01:00:00.000Z", inputTokens: 6 })] }),
    );

    expect(summary.totals.inputTokens).toBe(6);
  });

  it("puts rows either side of local midnight on different days", () => {
    const summary = summarizeUsage(
      input({
        dayOf: seoulDay,
        rows: [
          row({ at: "2026-12-08T14:59:00.000Z", inputTokens: 1 }),
          row({ at: "2026-12-08T15:01:00.000Z", inputTokens: 2 }),
        ],
      }),
    );

    expect(summary.byDay.map((day) => [day.date, day.bySource.claude_code?.inputTokens])).toEqual([
      ["2026-12-08", 1],
      ["2026-12-09", 2],
    ]);
  });

  it("reads the day of an instant whatever offset its timestamp is written in", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ at: "2026-12-08T23:59:00-05:00", inputTokens: 1 }),
          row({ at: "2026-12-09T00:01:00+09:00", inputTokens: 2 }),
        ],
      }),
    );

    expect(summary.byDay.map((day) => day.date)).toEqual(["2026-12-08", "2026-12-09"]);
    expect(summary.byDay[0]?.bySource.claude_code?.inputTokens).toBe(2);
    expect(summary.byDay[1]?.bySource.claude_code?.inputTokens).toBe(1);
  });

  it("leaves out a row whose time cannot be read", () => {
    const summary = summarizeUsage(
      input({
        range: "all",
        rows: [row({ at: "not a time", inputTokens: 9 }), row({ inputTokens: 1 })],
      }),
    );

    expect(summary.totals.inputTokens).toBe(1);
    expect(() => UsageSummarySchema.parse(summary)).not.toThrow();
  });

  it("defaults to the machine's calendar day when dayOf is not given", () => {
    const summary = summarizeUsage(
      input({ dayOf: undefined, rows: [row({ at: NOW.toISOString(), inputTokens: 1 })] }),
    );
    const expected = [
      NOW.getFullYear(),
      String(NOW.getMonth() + 1).padStart(2, "0"),
      String(NOW.getDate()).padStart(2, "0"),
    ].join("-");

    expect(summary.byDay.map((day) => day.date)).toEqual([expected]);
  });
});

describe("summarizeUsage amounts and value", () => {
  it("adds input, output, cache read and cache write into the total, and not reasoning twice", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            inputTokens: 10,
            outputTokens: 20,
            reasoningTokens: 5,
            cacheReadTokens: 300,
            cacheWriteTokens: 40,
          }),
        ],
      }),
    );

    expect(summary.totals).toMatchObject({
      inputTokens: 10,
      outputTokens: 20,
      reasoningTokens: 5,
      cacheReadTokens: 300,
      cacheWriteTokens: 40,
      totalTokens: 370,
    });
  });

  it("prices a row from the custom price, with cache write at the input price when none is set", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            model: PRICED,
            inputTokens: 1_000_000,
            outputTokens: 1_000_000,
            cacheReadTokens: 1_000_000,
            cacheWriteTokens: 1_000_000,
          }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(14.2, 10);
  });

  it("uses the cache-write price when one is set", () => {
    const summary = summarizeUsage(
      input({
        customPrices: { [PRICED]: { ...PRICE, cacheWritePerMillion: 2.5 } },
        rows: [
          row({
            model: PRICED,
            inputTokens: 1_000_000,
            outputTokens: 1_000_000,
            cacheReadTokens: 1_000_000,
            cacheWriteTokens: 1_000_000,
          }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(14.7, 10);
  });

  it("prices a model of the built-in table by the tool it ran in", () => {
    const summary = summarizeUsage(
      input({
        customPrices: {},
        rows: [row({ source: "codex", model: "gpt-6.2-sol", inputTokens: 1_000_000 })],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(1.25, 10);
    expect(summary.unpricedModels).toEqual([]);
  });

  it("uses a recorded cost when it is above zero", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            source: "opencode",
            model: PRICED,
            inputTokens: 1_000_000,
            reportedCostUsd: 0.5,
          }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBe(0.5);
  });

  it("does not list a model as unpriced when its recorded cost gave it a value", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ source: "opencode", model: UNPRICED, inputTokens: 5, reportedCostUsd: 0.25 })],
      }),
    );

    expect(summary.totals.valueUsd).toBe(0.25);
    expect(summary.unpricedModels).toEqual([]);
  });

  it("treats a recorded cost of zero as not recorded", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            source: "opencode",
            model: PRICED,
            inputTokens: 1_000_000,
            reportedCostUsd: 0,
          }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
  });

  it("leaves an unpriced model out of the value and lists it once", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: UNPRICED, inputTokens: 100, outputTokens: 50 }),
          row({ model: UNPRICED, inputTokens: 10 }),
        ],
      }),
    );

    expect(summary.totals.totalTokens).toBe(160);
    expect(summary.totals.valueUsd).toBeNull();
    expect(summary.bySource[0]?.amounts.valueUsd).toBeNull();
    expect(summary.byModel[0]?.amounts.valueUsd).toBeNull();
    expect(summary.unpricedModels).toEqual([UNPRICED]);
  });

  it("lists unpriced models sorted, and only those that have tokens in the range", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: "zeta-model", inputTokens: 1 }),
          row({ model: "alpha-model", inputTokens: 1 }),
          row({ model: "old-model", at: ago(30 * DAY_MS), inputTokens: 1 }),
          row({ model: "empty-model" }),
        ],
      }),
    );

    expect(summary.unpricedModels).toEqual(["alpha-model", "zeta-model"]);
  });

  it("keeps a group's value when only some of its models have a price", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: PRICED, inputTokens: 1_000_000 }),
          row({ model: UNPRICED, inputTokens: 1_000_000 }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
    expect(summary.totals.totalTokens).toBe(2_000_000);
    expect(summary.bySource[0]?.amounts.valueUsd).toBeCloseTo(2, 10);
    expect(summary.unpricedModels).toEqual([UNPRICED]);
    const byModel = Object.fromEntries(summary.byModel.map((entry) => [entry.model, entry]));
    expect(byModel[PRICED]?.amounts.valueUsd).toBeCloseTo(2, 10);
    expect(byModel[UNPRICED]?.amounts.valueUsd).toBeNull();
  });
});

describe("summarizeUsage via Chorus", () => {
  it("marks rows via Chorus by the record's own flag or by session id", () => {
    const summary = summarizeUsage(
      input({
        chorusSessionIds: { ...noSessions(), claude_code: new Set(["s-ledger"]) },
        rows: [
          row({ sessionId: "s-flag", startedByChorus: true, inputTokens: 10 }),
          row({ sessionId: "s-ledger", inputTokens: 20 }),
          row({ sessionId: "s-none", inputTokens: 40 }),
        ],
      }),
    );

    expect(summary.totals.inputTokens).toBe(70);
    expect(summary.totals.viaChorus.inputTokens).toBe(30);
    expect(summary.totals.viaChorus.totalTokens).toBe(30);
    expect(summary.bySource[0]?.amounts.inputTokens).toBe(70);
    expect(summary.bySource[0]?.viaChorus.inputTokens).toBe(30);
  });

  it("does not match a session id from another tool", () => {
    const summary = summarizeUsage(
      input({
        chorusSessionIds: { ...noSessions(), codex: new Set(["s1"]) },
        rows: [row({ source: "claude_code", sessionId: "s1", inputTokens: 10 })],
      }),
    );

    expect(summary.totals.viaChorus.inputTokens).toBe(0);
    expect(summary.totals.viaChorus.valueUsd).toBeNull();
  });

  it("values the via-Chorus share with the same prices as the whole", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: PRICED, startedByChorus: true, inputTokens: 1_000_000 }),
          row({ model: PRICED, inputTokens: 1_000_000 }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(4, 10);
    expect(summary.totals.viaChorus.valueUsd).toBeCloseTo(2, 10);
  });
});

describe("summarizeUsage by source", () => {
  it("lists tools in the order claude_code, codex, opencode with their oldest date", () => {
    const summary = summarizeUsage(
      input({
        ledgerSince: "2026-12-01T00:00:00.000Z",
        lastReadAt: { claude_code: "2026-12-09T11:00:00.000Z", codex: null },
        rows: [
          row({ source: "opencode", at: ago(HOUR_MS), inputTokens: 1 }),
          row({ source: "codex", at: ago(2 * HOUR_MS), inputTokens: 1 }),
          row({ source: "claude_code", at: ago(3 * HOUR_MS), inputTokens: 1 }),
          // Outside the 7d range, but it still decides when Chorus's record of the tool begins.
          row({ source: "claude_code", at: "2026-11-02T08:00:00.000Z", inputTokens: 1 }),
        ],
      }),
    );

    expect(summary.bySource.map((entry) => entry.source)).toEqual([
      "claude_code",
      "codex",
      "opencode",
    ]);
    const [claude, codex, opencode] = summary.bySource;
    expect(claude?.coverage).toEqual({
      since: "2026-11-02",
      lastReadAt: "2026-12-09T11:00:00.000Z",
      detail: "per_message",
      viaChorusExactSince: "2026-12-01T00:00:00.000Z",
      note: null,
    });
    expect(claude?.amounts.inputTokens).toBe(1);
    expect(codex?.coverage.since).toBe("2026-12-09");
    expect(codex?.coverage.lastReadAt).toBeNull();
    expect(opencode?.coverage.lastReadAt).toBeNull();
  });

  it("has no entry for a tool with no rows in the range", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "codex", at: ago(60 * DAY_MS), inputTokens: 1 }),
          row({ source: "claude_code", inputTokens: 1 }),
        ],
      }),
    );

    expect(summary.bySource.map((entry) => entry.source)).toEqual(["claude_code"]);
  });
});

describe("summarizeUsage Antigravity", () => {
  it("builds Antigravity from Chorus's own records only", () => {
    const summary = summarizeUsage(
      input({
        ledgerSince: "2026-12-01T00:00:00.000Z",
        chorusRecords: [
          record({
            profileId: "agy",
            providerKind: "acp",
            inputTokens: 100,
            cachedInputTokens: 30,
            outputTokens: 7,
          }),
        ],
      }),
    );

    expect(summary.bySource).toHaveLength(1);
    const agy = summary.bySource[0];
    expect(agy?.source).toBe("antigravity");
    expect(agy?.amounts).toMatchObject({
      inputTokens: 70,
      cacheReadTokens: 30,
      outputTokens: 7,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 107,
    });
    expect(agy?.amounts.valueUsd).toBeCloseTo((70 * 1.25 + 30 * 0.31 + 7 * 10) / 1_000_000, 12);
    expect(agy?.viaChorus).toEqual(agy?.amounts);
    expect(agy?.sessions).toBe(1);
    expect(agy?.coverage.detail).toBe("chorus_only");
    expect(summary.totals.viaChorus.totalTokens).toBe(107);
    expect(summary.totals.totalTokens).toBe(107);
    expect(summary.byDay[0]?.bySource.antigravity?.totalTokens).toBe(107);
    expect(summary.byModel).toHaveLength(1);
    expect(summary.byModel[0]).toMatchObject({
      source: "antigravity",
      model: "gemini-4-neon-high",
    });
  });

  it("matches the profile by agy or antigravity in any case, and only for acp", () => {
    const summary = summarizeUsage(
      input({
        chorusRecords: [
          record({
            profileId: "My-Antigravity",
            threadId: "t1",
            inputTokens: 1,
            cachedInputTokens: 0,
          }),
          record({ profileId: "AGY-work", threadId: "t2", inputTokens: 2, cachedInputTokens: 0 }),
          record({ profileId: "agy", providerKind: "claude", inputTokens: 400 }),
          record({ profileId: "opencode", providerKind: "acp", inputTokens: 800 }),
        ],
      }),
    );

    expect(summary.bySource).toHaveLength(1);
    expect(summary.bySource[0]?.amounts.inputTokens).toBe(3);
    expect(summary.bySource[0]?.sessions).toBe(2);
  });

  it("never counts a negative number of fresh input tokens", () => {
    const summary = summarizeUsage(
      input({
        chorusRecords: [record({ inputTokens: 10, cachedInputTokens: 50, outputTokens: 0 })],
      }),
    );

    expect(summary.bySource[0]?.amounts).toMatchObject({
      inputTokens: 0,
      cacheReadTokens: 50,
      totalTokens: 50,
    });
  });

  it("applies the range to Chorus's records and dates the entry from all of them", () => {
    const summary = summarizeUsage(
      input({
        chorusRecords: [
          record({
            recordedAt: ago(HOUR_MS),
            inputTokens: 10,
            cachedInputTokens: 0,
            outputTokens: 0,
          }),
          record({
            recordedAt: "2026-10-01T10:00:00.000Z",
            inputTokens: 999,
            cachedInputTokens: 0,
            outputTokens: 0,
          }),
        ],
      }),
    );

    expect(summary.bySource[0]?.amounts.inputTokens).toBe(10);
    expect(summary.bySource[0]?.coverage.since).toBe("2026-10-01");
  });

  it("lists the model of an Antigravity record as unpriced when it has no price", () => {
    const summary = summarizeUsage(input({ chorusRecords: [record({ model: UNPRICED })] }));

    expect(summary.bySource[0]?.amounts.valueUsd).toBeNull();
    expect(summary.unpricedModels).toEqual([UNPRICED]);
  });

  it("has no Antigravity entry without such records", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ inputTokens: 1 })],
        chorusRecords: [
          record({ profileId: "claude-main", providerKind: "claude" }),
          record({ profileId: "agy", recordedAt: ago(60 * DAY_MS) }),
        ],
      }),
    );

    expect(summary.bySource.map((entry) => entry.source)).toEqual(["claude_code"]);
  });

  it("does not add Chorus's own records for a tool that has records of its own", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ source: "claude_code", inputTokens: 10 })],
        chorusRecords: [
          record({ profileId: "claude-main", providerKind: "claude", inputTokens: 500 }),
        ],
      }),
    );

    expect(summary.totals.totalTokens).toBe(10);
  });
});

describe("summarizeUsage groups", () => {
  it("groups by model, largest first", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: "small", inputTokens: 5 }),
          row({ model: "large", inputTokens: 50 }),
          row({ model: "large", outputTokens: 50 }),
          row({ source: "codex", model: "small", inputTokens: 70 }),
        ],
      }),
    );

    expect(
      summary.byModel.map((entry) => [entry.source, entry.model, entry.amounts.totalTokens]),
    ).toEqual([
      ["claude_code", "large", 100],
      ["codex", "small", 70],
      ["claude_code", "small", 5],
    ]);
  });

  it("groups by project folder and names the Chorus project it belongs to", () => {
    const summary = summarizeUsage(
      input({
        projects: [{ id: "p1", path: "C:\\work\\demo" }],
        rows: [
          row({ projectPath: "c:/work/demo/packages/a", inputTokens: 5 }),
          row({ projectPath: "C:\\work\\demo", inputTokens: 7 }),
          row({ projectPath: "C:\\work\\demo-other", inputTokens: 3 }),
          row({ projectPath: "D:\\elsewhere", inputTokens: 2 }),
          row({ projectPath: null, inputTokens: 1000 }),
        ],
      }),
    );

    expect(
      summary.byProject.map((entry) => [entry.path, entry.projectId, entry.amounts.totalTokens]),
    ).toEqual([
      ["C:\\work\\demo", "p1", 7],
      ["c:/work/demo/packages/a", "p1", 5],
      ["C:\\work\\demo-other", null, 3],
      ["D:\\elsewhere", null, 2],
    ]);
  });

  it("names the most specific project when projects are nested", () => {
    const summary = summarizeUsage(
      input({
        projects: [
          { id: "outer", path: "C:/work/" },
          { id: "inner", path: "C:/work/demo" },
        ],
        rows: [
          row({ projectPath: "C:\\work\\demo\\src", inputTokens: 1 }),
          row({ projectPath: "C:\\work\\other", inputTokens: 1 }),
        ],
      }),
    );

    const ids = Object.fromEntries(summary.byProject.map((entry) => [entry.path, entry.projectId]));
    expect(ids["C:\\work\\demo\\src"]).toBe("inner");
    expect(ids["C:\\work\\other"]).toBe("outer");
  });

  it("counts sessions as distinct tool and session pairs, and active days as days with usage", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            source: "claude_code",
            sessionId: "a",
            at: "2026-12-09T01:00:00.000Z",
            inputTokens: 1,
          }),
          row({
            source: "claude_code",
            sessionId: "a",
            at: "2026-12-09T02:00:00.000Z",
            inputTokens: 1,
          }),
          row({
            source: "claude_code",
            sessionId: "b",
            at: "2026-12-08T02:00:00.000Z",
            inputTokens: 1,
          }),
          row({ source: "codex", sessionId: "a", at: "2026-12-07T02:00:00.000Z", inputTokens: 1 }),
          row({ source: "codex", sessionId: "c", at: "2026-12-07T03:00:00.000Z", inputTokens: 1 }),
        ],
      }),
    );

    expect(summary.totals.sessions).toBe(4);
    expect(summary.totals.activeDays).toBe(3);
    expect(summary.byDay.map((day) => day.date)).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(
      Object.fromEntries(summary.bySource.map((entry) => [entry.source, entry.sessions])),
    ).toEqual({
      claude_code: 2,
      codex: 2,
    });
  });

  it("splits a day by tool", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "claude_code", inputTokens: 3 }),
          row({ source: "codex", inputTokens: 4 }),
        ],
      }),
    );

    expect(summary.byDay).toHaveLength(1);
    expect(summary.byDay[0]?.bySource.claude_code?.inputTokens).toBe(3);
    expect(summary.byDay[0]?.bySource.codex?.inputTokens).toBe(4);
    expect(summary.byDay[0]?.bySource.opencode).toBeUndefined();
  });

  it("adds every tool into the totals", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "claude_code", model: PRICED, inputTokens: 1_000_000 }),
          row({ source: "codex", model: PRICED, inputTokens: 1_000_000 }),
          row({ source: "opencode", model: PRICED, inputTokens: 1_000_000 }),
        ],
        chorusRecords: [
          record({ model: PRICED, inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }),
        ],
      }),
    );

    expect(summary.totals.totalTokens).toBe(4_000_000);
    expect(summary.totals.valueUsd).toBeCloseTo(8, 10);
    expect(summary.totals.sessions).toBe(4);
  });
});

describe("summarizeUsage free routes", () => {
  it("values a model whose id ends in -free at zero and does not list it as unpriced", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "opencode", model: "muse-ember-1.1-free", inputTokens: 1_000_000 }),
          row({ source: "opencode", model: "opencode-go/muse-ember-1.1-free", outputTokens: 5 }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBe(0);
    expect(summary.byModel.map((entry) => entry.amounts.valueUsd)).toEqual([0, 0]);
    expect(summary.unpricedModels).toEqual([]);
  });

  it("lets the owner's own price for a free route win", () => {
    const summary = summarizeUsage(
      input({
        customPrices: { "muse-ember-1.1-free": PRICE },
        rows: [row({ source: "opencode", model: "muse-ember-1.1-free", inputTokens: 1_000_000 })],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
    expect(summary.unpricedModels).toEqual([]);
  });

  it("still lists a model with free in the middle of its id as unpriced", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "opencode", model: "freedom-model-9", inputTokens: 10 }),
          row({ source: "opencode", model: "x-free-tier", inputTokens: 10 }),
          row({ source: "opencode", model: "muse-free-2", inputTokens: 10 }),
        ],
      }),
    );

    expect(summary.unpricedModels).toEqual(["freedom-model-9", "muse-free-2", "x-free-tier"]);
    expect(summary.totals.valueUsd).toBeNull();
  });

  it("keeps the value of a mix: free routes add nothing, a priced model adds its value", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ source: "opencode", model: "muse-ember-1.1-free", inputTokens: 5_000_000 }),
          row({ source: "opencode", model: PRICED, inputTokens: 1_000_000 }),
        ],
      }),
    );

    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
    expect(summary.unpricedModels).toEqual([]);
  });
});

describe("summarizeUsage contract", () => {
  it("passes the contract's schema", () => {
    const summary = summarizeUsage(
      input({
        range: "30d",
        ledgerSince: "2026-12-01T00:00:00.000Z",
        lastReadAt: {
          claude_code: "2026-12-09T11:00:00.000Z",
          opencode: "2026-12-09T11:30:00.000Z",
        },
        chorusSessionIds: { ...noSessions(), codex: new Set(["cx1"]) },
        projects: [{ id: "p1", path: "C:\\work\\demo" }],
        rows: [
          row({
            model: PRICED,
            projectPath: "C:\\work\\demo",
            inputTokens: 10,
            outputTokens: 20,
            reasoningTokens: 5,
            cacheReadTokens: 30,
            cacheWriteTokens: 40,
          }),
          row({ source: "codex", sessionId: "cx1", model: "gpt-6.2-sol", inputTokens: 12 }),
          row({ source: "opencode", model: UNPRICED, inputTokens: 3, reportedCostUsd: 0 }),
          row({ source: "opencode", model: PRICED, inputTokens: 3, reportedCostUsd: 0.01 }),
        ],
        chorusRecords: [record()],
        scan: { running: true, lastFinishedAt: "2026-12-09T11:30:00.000Z" },
      }),
    );

    expect(() => UsageSummarySchema.parse(summary)).not.toThrow();
  });
});
