import { UsageSummarySchema, type ModelPrice } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { ClaudeLifetime, ClaudeLifetimeKinds } from "@/domain/usage/claudeLifetime.js";
import type { ExternalUsageRow, ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import { summarizeUsage, type UsageSummaryInput } from "@/domain/usage/usageSummary.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);
/** Seoul: UTC+9, so local midnight is 15:00 UTC the day before. */
const seoulDay = (at: Date): string =>
  new Date(at.getTime() + 9 * HOUR_MS).toISOString().slice(0, 10);

const PRICE: ModelPrice = { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2 };
const PRICED = "priced-model";
const UNPRICED = "made-up-model-9";

let counter = 0;

function row(overrides: Partial<ExternalUsageRow> = {}): ExternalUsageRow {
  counter += 1;
  return {
    source: "claude_code",
    sessionId: "s1",
    messageKey: `m${counter}`,
    at: "2026-12-01T10:00:00.000Z",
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

function lifetime(overrides: Partial<ClaudeLifetime> = {}): ClaudeLifetime {
  return {
    computedThrough: "2026-12-08",
    byModel: {},
    daily: [],
    firstSessionDate: null,
    totalSessions: null,
    ...overrides,
  };
}

function kinds(
  inputTokens: number,
  outputTokens = 0,
  cacheRead = 0,
  cacheWrite = 0,
): ClaudeLifetimeKinds {
  return { input: inputTokens, output: outputTokens, cacheRead, cacheWrite };
}

function claudeAmounts(summary: ReturnType<typeof summarizeUsage>) {
  return summary.bySource.find((entry) => entry.source === "claude_code");
}

function modelAmounts(summary: ReturnType<typeof summarizeUsage>, model: string) {
  return summary.byModel.find((entry) => entry.model === model)?.amounts;
}

describe("summarizeUsage with Claude Code's own totals: what is added", () => {
  it("changes nothing when there are no totals", () => {
    const rows = [row({ model: "m1", inputTokens: 10, outputTokens: 5 })];
    const without = summarizeUsage(input({ rows }));

    expect(summarizeUsage(input({ rows, lifetime: null }))).toEqual(without);
    expect(without.bySource[0]?.coverage.detail).toBe("per_message");
    expect(without.bySource[0]?.coverage.note).toBeNull();
  });

  it("adds the totals minus the stored rows, per model and per kind", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({
            model: "m1",
            inputTokens: 10,
            outputTokens: 20,
            cacheReadTokens: 300,
            cacheWriteTokens: 40,
          }),
        ],
        lifetime: lifetime({ byModel: { m1: kinds(100, 200, 3000, 400) } }),
      }),
    );

    expect(summary.totals).toMatchObject({
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 3000,
      cacheWriteTokens: 400,
      totalTokens: 3700,
    });
    expect(claudeAmounts(summary)?.amounts).toMatchObject({ inputTokens: 100, totalTokens: 3700 });
    expect(modelAmounts(summary, "m1")).toMatchObject({
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 3000,
      cacheWriteTokens: 400,
    });
  });

  it("adds nothing below zero when a stored count is larger than the totals", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "m1", inputTokens: 10 })],
        lifetime: lifetime({ byModel: { m1: kinds(5, 50) } }),
      }),
    );

    expect(summary.totals).toMatchObject({
      inputTokens: 10,
      outputTokens: 50,
      totalTokens: 60,
    });
  });

  it("changes nothing when the stored rows already hold everything in the totals", () => {
    const rows = [row({ model: "m1", inputTokens: 10, outputTokens: 20 })];
    const summary = summarizeUsage(
      input({
        rows,
        lifetime: lifetime({
          byModel: { m1: kinds(10, 20) },
          daily: [{ date: "2026-10-01", byModel: { m1: 99 } }],
        }),
      }),
    );

    expect(summary).toEqual(summarizeUsage(input({ rows })));
  });

  it("adds a model that only the totals know, with no row", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "m1", inputTokens: 1 })],
        lifetime: lifetime({ byModel: { "file-only": kinds(7, 3, 20, 5) } }),
      }),
    );

    expect(modelAmounts(summary, "file-only")).toMatchObject({
      inputTokens: 7,
      outputTokens: 3,
      cacheReadTokens: 20,
      cacheWriteTokens: 5,
      totalTokens: 35,
    });
    expect(summary.byModel.find((entry) => entry.model === "file-only")?.source).toBe(
      "claude_code",
    );
    expect(summary.totals.totalTokens).toBe(36);
  });

  it("leaves a model that only the rows know as it was", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "row-only", inputTokens: 8 })],
        lifetime: lifetime({ byModel: { "file-only": kinds(100) } }),
      }),
    );

    expect(modelAmounts(summary, "row-only")).toMatchObject({ inputTokens: 8, totalTokens: 8 });
    expect(summary.totals.totalTokens).toBe(108);
  });

  it("counts a row after the day the totals name in full", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "m1", at: "2026-12-09T08:00:00.000Z", inputTokens: 10 })],
        lifetime: lifetime({ byModel: { m1: kinds(100) } }),
      }),
    );

    // The totals know nothing of the 9th: 100 before it, and the 10 on top.
    expect(summary.totals.inputTokens).toBe(110);
  });

  it("counts a row on the day the totals name in full, as Claude Code reads that day again", () => {
    const summary = summarizeUsage(
      input({
        rows: [
          row({ model: "m1", at: "2026-12-07T23:59:00.000Z", inputTokens: 10 }),
          row({ model: "m1", at: "2026-12-08T00:01:00.000Z", inputTokens: 1000 }),
        ],
        lifetime: lifetime({ byModel: { m1: kinds(100) } }),
      }),
    );

    // The 10 on the 7th is inside the totals and taken off; the 1000 on the 8th is added.
    expect(summary.totals.inputTokens).toBe(90 + 10 + 1000);
  });

  it("splits the days by the local day when it takes the stored rows off", () => {
    const summary = summarizeUsage(
      input({
        dayOf: seoulDay,
        rows: [
          // 23:59 on the 7th in Seoul: before the day the totals name.
          row({ model: "m1", at: "2026-12-07T14:59:00.000Z", inputTokens: 10 }),
          // 00:00 on the 8th in Seoul: on it.
          row({ model: "m1", at: "2026-12-07T15:00:00.000Z", inputTokens: 1000 }),
        ],
        lifetime: lifetime({ byModel: { m1: kinds(100) } }),
      }),
    );

    expect(summary.totals.inputTokens).toBe(90 + 10 + 1000);
  });

  it("takes off every stored row of the tool, however old, and never another tool's rows", () => {
    const summary = summarizeUsage(
      input({
        range: "all",
        rows: [
          row({ model: "m1", at: "2026-01-02T00:00:00.000Z", inputTokens: 30 }),
          row({ source: "codex", model: "m1", inputTokens: 40 }),
        ],
        lifetime: lifetime({ byModel: { m1: kinds(100) } }),
      }),
    );

    expect(claudeAmounts(summary)?.amounts.inputTokens).toBe(100);
    expect(summary.bySource.find((entry) => entry.source === "codex")?.amounts.inputTokens).toBe(
      40,
    );
    expect(summary.totals.inputTokens).toBe(140);
  });

  it("makes the all-time total the sum of its four kinds", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "m1", inputTokens: 1, outputTokens: 2, cacheReadTokens: 3 })],
        lifetime: lifetime({
          byModel: { m1: kinds(11, 22, 33, 44), m2: kinds(5, 6, 7, 8) },
          daily: [{ date: "2026-10-01", byModel: { m1: 100 } }],
        }),
      }),
    );

    const { totals } = summary;
    expect(totals.totalTokens).toBe(
      totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens,
    );
    expect(totals.totalTokens).toBe(11 + 22 + 33 + 44 + 5 + 6 + 7 + 8);
  });
});

describe("summarizeUsage with Claude Code's own totals: what stays as it was", () => {
  it("adds no day, active day, session, project or via Chorus share for the lump", () => {
    const rows = [
      row({
        model: "m1",
        sessionId: "a",
        projectPath: "C:\\work\\demo",
        startedByChorus: true,
        inputTokens: 10,
      }),
    ];
    const plain = summarizeUsage(input({ rows }));

    const summary = summarizeUsage(
      input({ rows, lifetime: lifetime({ byModel: { m1: kinds(1_000_000) } }) }),
    );

    expect(summary.byDay).toEqual(plain.byDay);
    expect(summary.byProject).toEqual(plain.byProject);
    expect(summary.totals.activeDays).toBe(plain.totals.activeDays);
    expect(summary.totals.sessions).toBe(plain.totals.sessions);
    expect(summary.totals.viaChorus).toEqual(plain.totals.viaChorus);
    expect(claudeAmounts(summary)?.sessions).toBe(1);
    expect(claudeAmounts(summary)?.viaChorus).toEqual(claudeAmounts(plain)?.viaChorus);
    expect(summary.totals.inputTokens).toBe(1_000_000);
  });

  it("builds a tool entry from the totals alone when it has no rows at all", () => {
    const summary = summarizeUsage(input({ lifetime: lifetime({ byModel: { m1: kinds(500) } }) }));

    expect(summary.bySource.map((entry) => entry.source)).toEqual(["claude_code"]);
    expect(claudeAmounts(summary)).toMatchObject({
      sessions: 0,
      amounts: { inputTokens: 500, totalTokens: 500 },
    });
    expect(summary.byDay).toEqual([]);
    expect(summary.totals).toMatchObject({ sessions: 0, activeDays: 0 });
  });

  it("passes the contract's schema in every range", () => {
    const totals = lifetime({
      byModel: { m1: kinds(1000, 2000, 3000, 400), [PRICED]: kinds(1_000_000) },
      daily: [
        { date: "2026-10-01", byModel: { m1: 100, [PRICED]: 50 } },
        { date: "2026-11-20", byModel: { m1: 70 } },
      ],
      firstSessionDate: "2026-05-19T14:12:51.528Z",
    });
    const rows = [row({ model: "m1", at: "2026-11-25T10:00:00.000Z", inputTokens: 3 })];

    for (const range of ["today", "7d", "30d", "90d", "all"] as const) {
      const summary = summarizeUsage(input({ range, rows, lifetime: totals }));
      expect(() => UsageSummarySchema.parse(summary), range).not.toThrow();
    }
  });
});

describe("summarizeUsage with Claude Code's own totals: value", () => {
  it("prices the lump of a priced model and leaves an unpriced one without a value", () => {
    const summary = summarizeUsage(
      input({
        lifetime: lifetime({
          byModel: {
            [PRICED]: kinds(1_000_000, 1_000_000, 1_000_000, 1_000_000),
            [UNPRICED]: kinds(5),
          },
        }),
      }),
    );

    expect(modelAmounts(summary, PRICED)?.valueUsd).toBeCloseTo(14.2, 10);
    expect(modelAmounts(summary, UNPRICED)?.valueUsd).toBeNull();
    expect(summary.totals.valueUsd).toBeCloseTo(14.2, 10);
    expect(claudeAmounts(summary)?.amounts.valueUsd).toBeCloseTo(14.2, 10);
    expect(summary.unpricedModels).toEqual([UNPRICED]);
  });

  it("prices the lump with the same prices as a row", () => {
    const priced = summarizeUsage(
      input({ rows: [row({ model: PRICED, inputTokens: 1_000_000, outputTokens: 500_000 })] }),
    );
    const lump = summarizeUsage(
      input({ lifetime: lifetime({ byModel: { [PRICED]: kinds(1_000_000, 500_000) } }) }),
    );

    expect(lump.totals.valueUsd).toBeCloseTo(priced.totals.valueUsd ?? Number.NaN, 10);
  });

  it("gives a day known only as a total no value, and lists no model as unpriced for it", () => {
    const summary = summarizeUsage(
      input({
        range: "90d",
        rows: [row({ model: PRICED, at: "2026-12-01T10:00:00.000Z", inputTokens: 1_000_000 })],
        lifetime: lifetime({
          byModel: { [PRICED]: kinds(5_000_000) },
          daily: [{ date: "2026-11-01", byModel: { [PRICED]: 700, [UNPRICED]: 300 } }],
        }),
      }),
    );

    const day = summary.byDay[0];
    expect(day?.date).toBe("2026-11-01");
    expect(day?.bySource.claude_code?.valueUsd).toBeNull();
    expect(modelAmounts(summary, UNPRICED)).toMatchObject({ totalTokens: 300, valueUsd: null });
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.totals.valueUsd).toBeCloseTo(2, 10);
  });
});

const SPAN = lifetime({
  byModel: { m1: kinds(2000, 1000, 0, 0) },
  daily: [
    { date: "2026-10-01", byModel: { m1: 100 } },
    { date: "2026-11-08", byModel: { m1: 200 } },
    { date: "2026-11-09", byModel: { m1: 300, m2: 30 } },
    { date: "2026-11-15", byModel: { m1: 400 } },
    { date: "2026-11-20", byModel: { m1: 500 } },
    { date: "2026-12-05", byModel: { m1: 600 } },
    { date: "2026-12-09", byModel: { m1: 700 } },
  ],
  firstSessionDate: "2026-05-19T14:12:51.528Z",
});
/** The oldest stored row is on 2026-11-20. */
const SPAN_ROWS = [
  row({ model: "m1", at: "2026-11-20T10:00:00.000Z", inputTokens: 50 }),
  row({ model: "m1", at: "2026-12-05T10:00:00.000Z", inputTokens: 60 }),
];

describe("summarizeUsage with Claude Code's own totals: days known only as totals", () => {
  it("draws the days before the oldest stored row, and no other, as totals only", () => {
    const summary = summarizeUsage(input({ rows: SPAN_ROWS, lifetime: SPAN }));

    expect(summary.byDay.map((day) => day.date)).toEqual([
      "2026-10-01",
      "2026-11-08",
      "2026-11-09",
      "2026-11-15",
      "2026-11-20",
      "2026-12-05",
    ]);
    const first = summary.byDay[0]?.bySource.claude_code;
    expect(first).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 100,
      valueUsd: null,
    });
    expect(summary.byDay[2]?.bySource.claude_code?.totalTokens).toBe(330);
  });

  it("shows only the stored rows on a day that has them, not the day's total", () => {
    const summary = summarizeUsage(input({ rows: SPAN_ROWS, lifetime: SPAN }));

    const twentieth = summary.byDay.find((day) => day.date === "2026-11-20");
    expect(twentieth?.bySource.claude_code?.totalTokens).toBe(50);
    expect(twentieth?.bySource.claude_code?.inputTokens).toBe(50);
  });

  it("leaves the day the totals name, and later days, out when no row is stored at all", () => {
    const summary = summarizeUsage(
      input({
        lifetime: lifetime({
          byModel: { m1: kinds(1000) },
          daily: [
            { date: "2026-12-06", byModel: { m1: 5 } },
            { date: "2026-12-07", byModel: { m1: 10 } },
            { date: "2026-12-08", byModel: { m1: 20 } },
            { date: "2026-12-09", byModel: { m1: 30 } },
          ],
        }),
      }),
    );

    expect(summary.byDay.map((day) => day.date)).toEqual(["2026-12-06", "2026-12-07"]);
  });

  it("counts the days as active days in range all and adds nothing to the totals for them", () => {
    const summary = summarizeUsage(input({ rows: SPAN_ROWS, lifetime: SPAN }));
    const plain = summarizeUsage(input({ rows: SPAN_ROWS }));

    expect(summary.totals.activeDays).toBe(6);
    expect(summary.totals.sessions).toBe(plain.totals.sessions);
    // The totals hold the lump (3000 - 110) and the rows (110); the days sit inside the lump.
    expect(summary.totals.totalTokens).toBe(3000);
    expect(claudeAmounts(summary)?.amounts.totalTokens).toBe(3000);
    expect(modelAmounts(summary, "m1")?.totalTokens).toBe(3000);
    expect(modelAmounts(summary, "m2")).toBeUndefined();
  });

  it("adds the days inside a window to the day list, the totals, the tool and its models", () => {
    const summary = summarizeUsage(input({ range: "30d", rows: SPAN_ROWS, lifetime: SPAN }));

    // The 30 days reach back to 2026-11-09. The 8th and the 1st of October are outside; the 20th
    // and the 5th of December have rows.
    expect(summary.byDay.map((day) => day.date)).toEqual([
      "2026-11-09",
      "2026-11-15",
      "2026-11-20",
      "2026-12-05",
    ]);
    expect(summary.totals.inputTokens).toBe(110);
    expect(summary.totals.totalTokens).toBe(110 + 330 + 400);
    expect(summary.totals.activeDays).toBe(4);
    expect(claudeAmounts(summary)?.amounts.totalTokens).toBe(110 + 330 + 400);
    expect(modelAmounts(summary, "m1")?.totalTokens).toBe(110 + 300 + 400);
    expect(modelAmounts(summary, "m2")).toMatchObject({ totalTokens: 30, inputTokens: 0 });
  });

  it("leaves the lump out of a window, because it has no date", () => {
    const summary = summarizeUsage(input({ range: "90d", rows: SPAN_ROWS, lifetime: SPAN }));

    // 90 days reach back to 2026-09-10, so 100 on the 1st of October is in.
    expect(summary.totals.totalTokens).toBe(110 + 100 + 200 + 330 + 400);
    expect(summary.totals.inputTokens).toBe(110);
    expect(summary.totals.outputTokens).toBe(0);
  });

  it("adds nothing in a window that holds none of those days", () => {
    const rows = [row({ model: "m1", at: "2026-12-05T10:00:00.000Z", inputTokens: 60 })];
    const plain = summarizeUsage(input({ range: "7d", rows }));

    expect(summarizeUsage(input({ range: "7d", rows, lifetime: SPAN }))).toEqual(plain);
    expect(summarizeUsage(input({ range: "today", rows, lifetime: SPAN }))).toEqual(
      summarizeUsage(input({ range: "today", rows })),
    );
  });

  it("counts a day once when its total and rows both exist in a window", () => {
    const summary = summarizeUsage(
      input({
        range: "30d",
        rows: [row({ model: "m1", at: "2026-11-15T10:00:00.000Z", inputTokens: 5 })],
        lifetime: lifetime({
          byModel: { m1: kinds(5000) },
          daily: [{ date: "2026-11-15", byModel: { m1: 999 } }],
        }),
      }),
    );

    expect(summary.byDay).toHaveLength(1);
    expect(summary.totals.totalTokens).toBe(5);
  });
});

describe("summarizeUsage with Claude Code's own totals: coverage", () => {
  it("says the tool has daily totals and when they begin, in range all", () => {
    const summary = summarizeUsage(input({ rows: SPAN_ROWS, lifetime: SPAN }));

    expect(claudeAmounts(summary)?.coverage).toEqual({
      since: "2026-05-19",
      lastReadAt: null,
      detail: "daily_summary",
      viaChorusExactSince: null,
      note: "Includes 2.9k tokens from before Nov 20 that Claude Code has since deleted, taken from its own totals: daily totals from Oct 1 to Nov 15 and one lump before that, with no per-message detail.",
    });
  });

  it("keeps the last read time and the exact via Chorus date it had", () => {
    const summary = summarizeUsage(
      input({
        rows: SPAN_ROWS,
        lifetime: SPAN,
        ledgerSince: "2026-12-01T00:00:00.000Z",
        lastReadAt: { claude_code: "2026-12-09T11:00:00.000Z" },
      }),
    );

    expect(claudeAmounts(summary)?.coverage).toMatchObject({
      lastReadAt: "2026-12-09T11:00:00.000Z",
      viaChorusExactSince: "2026-12-01T00:00:00.000Z",
    });
  });

  it("begins at the first day of the totals when the first session is not recorded", () => {
    const summary = summarizeUsage(
      input({ rows: SPAN_ROWS, lifetime: { ...SPAN, firstSessionDate: null } }),
    );

    expect(claudeAmounts(summary)?.coverage.since).toBe("2026-10-01");
  });

  it("begins at the oldest stored row when the totals give no earlier date", () => {
    const summary = summarizeUsage(
      input({
        rows: SPAN_ROWS,
        lifetime: lifetime({ byModel: { m1: kinds(5000) } }),
      }),
    );

    expect(claudeAmounts(summary)?.coverage).toMatchObject({
      since: "2026-11-20",
      detail: "daily_summary",
    });
    expect(claudeAmounts(summary)?.coverage.note).toContain(
      "taken from its own totals: one lump with no daily detail, with no per-message detail.",
    );
  });

  it("says in a window that the days are totals only, from the first day in the window", () => {
    const summary = summarizeUsage(input({ range: "30d", rows: SPAN_ROWS, lifetime: SPAN }));

    expect(claudeAmounts(summary)?.coverage).toMatchObject({
      since: "2026-11-09",
      detail: "daily_summary",
      note: "Includes 730 tokens from Nov 9 to Nov 15 that Claude Code has since deleted, taken from its own daily totals: one total per day, with no input, output or cache split, no per-message detail and no dollar value.",
    });
  });

  it("names the year of a date that is not in this year", () => {
    const summary = summarizeUsage(
      input({
        now: new Date("2027-01-05T12:00:00.000Z"),
        rows: [row({ model: "m1", at: "2026-12-30T10:00:00.000Z", inputTokens: 1 })],
        lifetime: lifetime({
          computedThrough: "2026-12-31",
          byModel: { m1: kinds(10_000_000_000) },
          daily: [{ date: "2026-12-29", byModel: { m1: 5_000_000 } }],
        }),
      }),
    );

    expect(claudeAmounts(summary)?.coverage.note).toBe(
      "Includes 10b tokens from before Dec 30, 2026 that Claude Code has since deleted, taken from its own totals: the daily total for Dec 29, 2026 and one lump before that, with no per-message detail.",
    );
  });

  it("states a lump of billions and daily totals in the same short form as the page", () => {
    const summary = summarizeUsage(
      input({
        rows: [row({ model: "claude-x", at: "2026-11-11T10:00:00.000Z", inputTokens: 100 })],
        lifetime: lifetime({
          byModel: { "claude-x": kinds(400_000_100, 1_000_000_000, 24_000_000_000) },
          daily: [
            { date: "2026-09-23", byModel: { "claude-x": 1_000_000_000 } },
            { date: "2026-11-10", byModel: { "claude-x": 2_000_000_000 } },
          ],
          firstSessionDate: "2026-05-19T14:12:51.528Z",
        }),
      }),
    );

    expect(claudeAmounts(summary)?.coverage.note).toBe(
      "Includes 25.4b tokens from before Nov 11 that Claude Code has since deleted, taken from its own totals: daily totals from Sep 23 to Nov 10 and one lump before that, with no per-message detail.",
    );
  });

  it("leaves the other tools' coverage as it was", () => {
    const summary = summarizeUsage(
      input({
        rows: [...SPAN_ROWS, row({ source: "codex", inputTokens: 3 })],
        lifetime: SPAN,
      }),
    );

    const codex = summary.bySource.find((entry) => entry.source === "codex");
    expect(codex?.coverage).toMatchObject({ detail: "per_message", note: null });
  });
});

describe("summarizeUsage with Claude Code's own totals: its session count", () => {
  /** `count` stored sessions, each with one row on `day`, named `${name}-${n}`. */
  function sessionsOn(name: string, count: number, day: string) {
    return Array.from({ length: count }, (_, index) =>
      row({
        sessionId: `${name}-${index}`,
        at: `${day}T10:00:00.000Z`,
        model: "m1",
        inputTokens: 1,
      }),
    );
  }

  /**
   * 50 stored sessions. 46 began before 2026-12-08, the day the totals name; one of those carries
   * on into it. 4 began on or after it.
   */
  const STORED_ROWS = [
    ...sessionsOn("old", 45, "2026-12-01"),
    ...sessionsOn("carried", 1, "2026-12-05"),
    row({ sessionId: "old-0", at: "2026-12-08T11:00:00.000Z", model: "m1", inputTokens: 1 }),
    ...sessionsOn("on-the-day", 1, "2026-12-08"),
    ...sessionsOn("later", 3, "2026-12-09"),
  ];

  const withSessions = (totalSessions: number | null) =>
    lifetime({ byModel: { m1: kinds(1000) }, totalSessions });

  it("starts from 50 stored sessions", () => {
    const summary = summarizeUsage(input({ rows: STORED_ROWS }));

    expect(claudeAmounts(summary)?.sessions).toBe(50);
  });

  it("adds the sessions that began on or after the totals' last day to the totals' count", () => {
    const summary = summarizeUsage(input({ rows: STORED_ROWS, lifetime: withSessions(149) }));

    expect(claudeAmounts(summary)?.sessions).toBe(153);
    expect(summary.totals.sessions).toBe(153);
  });

  it("moves the grand total by the same difference, other tools' sessions included", () => {
    const summary = summarizeUsage(
      input({
        rows: [...STORED_ROWS, row({ source: "codex", sessionId: "cx", inputTokens: 3 })],
        lifetime: withSessions(149),
      }),
    );

    expect(summary.totals.sessions).toBe(154);
  });

  it("leaves the stored count when the totals name no session count", () => {
    const summary = summarizeUsage(input({ rows: STORED_ROWS, lifetime: withSessions(null) }));

    expect(claudeAmounts(summary)?.sessions).toBe(50);
    expect(summary.totals.sessions).toBe(50);
  });

  it("never lowers the count: totals that hold fewer sessions than are stored change nothing", () => {
    const summary = summarizeUsage(input({ rows: STORED_ROWS, lifetime: withSessions(20) }));

    expect(claudeAmounts(summary)?.sessions).toBe(50);
    expect(summary.totals.sessions).toBe(50);
  });

  it("gives the totals' count when no session is stored at all", () => {
    const summary = summarizeUsage(input({ lifetime: withSessions(149) }));

    expect(claudeAmounts(summary)?.sessions).toBe(149);
    expect(summary.totals.sessions).toBe(149);
  });

  it("leaves a shorter range alone, because the totals' count has no days", () => {
    const rows = [
      ...sessionsOn("recent", 50, "2026-12-01"),
      ...sessionsOn("later", 4, "2026-12-09"),
    ];
    const without = summarizeUsage(input({ range: "30d", rows }));
    const summary = summarizeUsage(input({ range: "30d", rows, lifetime: withSessions(149) }));

    expect(claudeAmounts(summary)?.sessions).toBe(54);
    expect(summary.totals.sessions).toBe(without.totals.sessions);
  });

  it("stays a valid summary", () => {
    const summary = summarizeUsage(input({ rows: STORED_ROWS, lifetime: withSessions(149) }));

    expect(() => UsageSummarySchema.parse(summary)).not.toThrow();
  });
});
