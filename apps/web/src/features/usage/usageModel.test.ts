import {
  emptyUsageAmounts,
  type ModelPrice,
  type UsageAmounts,
  type UsageCoverage,
  type UsageDay,
  type UsageModelRow,
  type UsageProjectRow,
  type UsageSourceId,
  type UsageSourceSummary,
  type UsageSummary,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import {
  cachedShare,
  chartGap,
  chartLabels,
  coverageLine,
  dayColumns,
  dayLabel,
  EMPTY_PRICE,
  folderName,
  formatCompact,
  formatCount,
  formatShare,
  formatUsd,
  heroChips,
  legendSources,
  lastReadText,
  limitChips,
  localDateKey,
  modelLines,
  monthDay,
  newestRead,
  partialValueNote,
  priceForModel,
  projectLines,
  shareOf,
  toolRows,
  unsplitTokens,
  withModelPrice,
} from "./usageModel";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const NOW_ISO = new Date(NOW).toISOString();

function amountsOf(totalTokens: number, valueUsd: number | null = null): UsageAmounts {
  return { ...emptyUsageAmounts(), inputTokens: totalTokens, totalTokens, valueUsd };
}

function sourceOf(
  source: UsageSourceId,
  totalTokens: number,
  viaTokens: number,
  coverage: Partial<UsageCoverage> = {},
  sessions = 0,
): UsageSourceSummary {
  return {
    source,
    amounts: amountsOf(totalTokens),
    viaChorus: amountsOf(viaTokens),
    sessions,
    coverage: {
      since: null,
      lastReadAt: null,
      detail: "per_message",
      viaChorusExactSince: null,
      note: null,
      ...coverage,
    },
  };
}

function summaryOf(overrides: Partial<UsageSummary> = {}): UsageSummary {
  return {
    range: "7d",
    generatedAt: NOW_ISO,
    totals: { ...emptyUsageAmounts(), sessions: 0, activeDays: 0, viaChorus: emptyUsageAmounts() },
    bySource: [],
    byDay: [],
    byModel: [],
    byProject: [],
    unpricedModels: [],
    scan: { running: false, lastFinishedAt: null },
    ...overrides,
  };
}

describe("usage formatting", () => {
  it("groups whole tokens with commas", () => {
    expect(formatCount(412_600_000)).toBe("412,600,000");
  });

  it("shows dollars with cents and a sliver as under a cent", () => {
    expect(formatUsd(1284)).toBe("$1,284.00");
    expect(formatUsd(0.004)).toBe("<$0.01");
  });

  it("rounds a share to a whole percent and reads a missing whole as zero", () => {
    expect(formatShare(shareOf(41, 100))).toBe("41%");
    expect(shareOf(5, 0)).toBe(0);
  });
});

describe("day labels", () => {
  it("names the local day of a timestamp as YYYY-MM-DD", () => {
    expect(localDateKey(new Date(2026, 11, 9, 12).getTime())).toBe("2026-12-09");
  });

  it("gives a weekday and day, and a month and day", () => {
    expect(dayLabel("2026-12-03")).toBe("Thu 3");
    expect(monthDay("2026-12-03")).toBe("Dec 3");
  });

  it("labels a week with each weekday and ends on Today", () => {
    const dates = [
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ];
    expect(chartLabels(dates, "2026-12-09")).toEqual([
      "Thu 3",
      "Fri 4",
      "Sat 5",
      "Sun 6",
      "Mon 7",
      "Tue 8",
      "Today",
    ]);
  });

  it("labels a longer range every few days and still ends on Today", () => {
    const dates = Array.from({ length: 30 }, (_, index) => {
      const day = new Date(Date.UTC(2026, 10, 10) + index * 86_400_000);
      return day.toISOString().slice(0, 10);
    });
    const labels = chartLabels(dates, dates[29] ?? "");
    expect(labels.filter((label) => label !== "")).toHaveLength(6);
    expect(labels[29]).toBe("Today");
    expect(labels[4]).toBe(monthDay(dates[4] ?? ""));
    expect(labels[0]).toBe("");
  });
});

describe("day chart gap", () => {
  it("leaves a week to the stylesheet's wide gap", () => {
    expect(chartGap(1)).toBeNull();
    expect(chartGap(7)).toBeNull();
  });

  it("keeps a month at the 4 px gap and thins it as days are added", () => {
    expect(chartGap(30)).toBe("min(4px, 1%)");
    expect(chartGap(120)).toBe("min(4px, 0.25%)");
    expect(chartGap(90)).toBe("min(4px, 0.333%)");
  });

  it("never lets the gaps take more than 30 percent of the width", () => {
    for (const days of [8, 45, 120, 400, 1500]) {
      const percent = Number(/, ([\d.]+)%\)/.exec(chartGap(days) ?? "")?.[1]);
      expect((days - 1) * percent).toBeLessThanOrEqual(30);
    }
  });
});

describe("compact counts", () => {
  it.each([
    [0, "0"],
    [950, "950"],
    [1_000, "1.00k"],
    [12_345, "12.3k"],
    [117_030_774, "117m"],
    [462_000_000, "462m"],
    [3_166_335_840, "3.17b"],
    [5_804_475_601, "5.80b"],
    [25_400_000_000, "25.4b"],
  ])("writes %d with three significant digits as %s", (count, text) => {
    expect(formatCompact(count)).toBe(text);
  });

  it("rounds up into the next unit instead of writing 1000m", () => {
    expect(formatCompact(999_600_000)).toBe("1.00b");
    expect(formatCompact(999_600)).toBe("1.00m");
  });

  it("keeps counting in billions past a thousand billion instead of writing an exponent", () => {
    expect(formatCompact(999_999_999_999)).toBe("1000b");
    expect(formatCompact(1_500_000_000_000)).toBe("1500b");
  });
});

describe("rows whose dollar value prices only part of the tokens", () => {
  function amounts(overrides: Partial<UsageAmounts>): UsageAmounts {
    return { ...emptyUsageAmounts(), ...overrides };
  }

  it("counts the tokens that have no split into input, output and cache", () => {
    expect(
      unsplitTokens(
        amounts({
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 100,
          cacheWriteTokens: 2,
          totalTokens: 3117,
        }),
      ),
    ).toBe(3000);
  });

  it("is zero when the kinds add up to the total, and never negative", () => {
    expect(unsplitTokens(amounts({ inputTokens: 10, totalTokens: 10 }))).toBe(0);
    expect(unsplitTokens(amounts({ inputTokens: 10, totalTokens: 4 }))).toBe(0);
  });

  it("says how many of the row's tokens the dollar value prices", () => {
    const row = amounts({
      inputTokens: 50_000_000,
      outputTokens: 7_030_774,
      cacheReadTokens: 40_000_000,
      cacheWriteTokens: 20_000_000,
      totalTokens: 3_166_335_840,
      valueUsd: 24.05,
    });

    expect(partialValueNote(row)).toBe("for 117m of 3.17b tokens");
  });

  it("says nothing when every token is split", () => {
    const row = amounts({ inputTokens: 90, outputTokens: 10, totalTokens: 100, valueUsd: 1.5 });

    expect(partialValueNote(row)).toBeNull();
  });

  it("puts the note on tool, model and project rows alike", () => {
    const partial = amounts({ inputTokens: 100, totalTokens: 1_000, valueUsd: 2 });
    const entry = { ...sourceOf("codex", 1_000, 0), amounts: partial };

    expect(toolRows([entry])[0]?.valueNote).toBe("for 100 of 1.00k tokens");
    expect(
      modelLines([{ source: "codex", model: "gpt-6.1-sol", amounts: partial }], [])[0]?.valueNote,
    ).toBe("for 100 of 1.00k tokens");
    expect(
      projectLines([{ path: "C:/work/a", projectId: null, amounts: partial }], [])[0]?.valueNote,
    ).toBe("for 100 of 1.00k tokens");
  });

  it("says nothing when no dollar value is shown", () => {
    const unsplit = { inputTokens: 10, totalTokens: 1_000_000 };

    expect(partialValueNote(amounts({ ...unsplit, valueUsd: null }))).toBeNull();
    expect(partialValueNote(amounts({ ...unsplit, valueUsd: 0 }))).toBeNull();
  });
});

describe("hero chips", () => {
  it("shows the share through Uriel, sessions and the token parts", () => {
    const summary = summaryOf({
      totals: {
        ...emptyUsageAmounts(),
        inputTokens: 1000,
        totalTokens: 1000,
        sessions: 3,
        activeDays: 1,
        viaChorus: amountsOf(250),
      },
    });
    expect(heroChips(summary).map((chip) => chip.text)).toEqual([
      "25% through Uriel",
      "3 sessions",
      "in 1,000",
    ]);
    expect(heroChips(summary)[0]?.tone).toBe("blue");
  });

  it("leaves out the share chip when nothing, or too little to read as 1%, ran through Uriel", () => {
    const totals = {
      ...emptyUsageAmounts(),
      inputTokens: 1_000_000_000,
      totalTokens: 1_000_000_000,
      sessions: 3,
      activeDays: 1,
    };
    const none = summaryOf({ totals: { ...totals, viaChorus: emptyUsageAmounts() } });
    const sliver = summaryOf({ totals: { ...totals, viaChorus: amountsOf(1_000) } });
    expect(heroChips(none).map((chip) => chip.id)).not.toContain("via");
    expect(heroChips(sliver).map((chip) => chip.id)).not.toContain("via");
  });

  it("leaves out zero parts and uses the singular for one session", () => {
    const summary = summaryOf({
      totals: {
        ...emptyUsageAmounts(),
        totalTokens: 5,
        outputTokens: 5,
        sessions: 1,
        activeDays: 1,
        viaChorus: emptyUsageAmounts(),
      },
    });
    expect(heroChips(summary).map((chip) => chip.text)).toEqual(["1 session", "out 5"]);
  });

  it("names the tokens known only as totals, so the parts still add up to the total", () => {
    const summary = summaryOf({
      totals: {
        ...emptyUsageAmounts(),
        inputTokens: 1000,
        cacheReadTokens: 4000,
        totalTokens: 1_005_000,
        sessions: 2,
        activeDays: 3,
        viaChorus: emptyUsageAmounts(),
      },
    });
    expect(heroChips(summary).map((chip) => chip.text)).toEqual([
      "2 sessions",
      "in 1,000",
      "cache read 4,000",
      "80% of input cached",
      "totals only 1,000,000",
    ]);
  });

  it("adds no daily-totals chip when the four parts make up the total", () => {
    const summary = summaryOf({
      totals: {
        ...emptyUsageAmounts(),
        inputTokens: 600,
        outputTokens: 400,
        totalTokens: 1000,
        sessions: 0,
        activeDays: 1,
        viaChorus: emptyUsageAmounts(),
      },
    });
    expect(heroChips(summary).map((chip) => chip.id)).toEqual(["in", "out"]);
  });
});

describe("tool rows", () => {
  it("lists tools by tokens with a share through Uriel and its sessions", () => {
    const rows = toolRows([
      sourceOf("codex", 880, 190, {}, 24),
      sourceOf("claude_code", 1000, 410, {}, 61),
    ]);
    expect(rows.map((row) => row.label)).toEqual(["Claude Code", "Codex"]);
    expect(rows[0]).toMatchObject({
      tokens: "1,000",
      sub: "41% through Uriel · 61 sessions",
      share: 0.41,
      note: null,
    });
  });

  it("shows the coverage note in place of the share for a tool that keeps no records", () => {
    const rows = toolRows([
      sourceOf("antigravity", 19, 19, {
        detail: "chorus_only",
        note: "Keeps no records: only what ran through Uriel.",
      }),
    ]);
    expect(rows[0]).toMatchObject({
      sub: "Keeps no records: only what ran through Uriel.",
      share: null,
      note: null,
    });
  });

  it("leaves the share out of a tool that ran nothing through Uriel", () => {
    const rows = toolRows([sourceOf("claude_code", 1000, 0, {}, 50)]);
    expect(rows[0]?.sub).toBe("50 sessions");
    expect(rows[0]?.share).toBeNull();
  });

  it("leaves the share out when it would only read 0%", () => {
    const rows = toolRows([sourceOf("codex", 1_000_000_000, 1_000, {}, 1)]);
    expect(rows[0]?.sub).toBe("1 session");
    expect(rows[0]?.share).toBeNull();
  });

  it("has no second line for a tool with no share and no sessions", () => {
    const rows = toolRows([sourceOf("opencode", 500, 0)]);
    expect(rows[0]?.sub).toBeNull();
    expect(rows[0]?.share).toBeNull();
  });

  it("still shows a 12% share with its sessions", () => {
    const rows = toolRows([sourceOf("codex", 1000, 120, {}, 50)]);
    expect(rows[0]?.sub).toBe("12% through Uriel · 50 sessions");
    expect(rows[0]?.share).toBe(0.12);
  });

  it("drops a tool with no tokens and no note", () => {
    expect(toolRows([sourceOf("opencode", 0, 0)])).toEqual([]);
  });

  it("shows the value of a tool only when some of it is priced", () => {
    const priced = { ...sourceOf("codex", 880, 190), amounts: amountsOf(880, 214) };
    expect(toolRows([priced])[0]?.value).toBe("$214.00");
    expect(toolRows([sourceOf("codex", 880, 190)])[0]?.value).toBeNull();
  });
});

describe("limit chips", () => {
  const providers = createDemoData(NOW).shell.providers;

  it("shows each provider window of a tool with its reset time", () => {
    const chips = limitChips(providers, "claude", NOW);
    expect(chips).toHaveLength(1);
    expect(chips[0]?.text.startsWith("5h window 62%, resets")).toBe(true);
    expect(chips[0]?.warn).toBe(false);
  });

  it("marks a window at or above the warning share", () => {
    expect(limitChips(providers, "agy", NOW)[0]?.warn).toBe(true);
    expect(limitChips(providers, "codex", NOW)[0]?.warn).toBe(false);
  });

  it("has no chips for a tool with no provider", () => {
    expect(limitChips(providers, "opencode", NOW)).toEqual([]);
  });
});

describe("day columns", () => {
  const byDay: UsageDay[] = [
    {
      date: "2026-12-08",
      bySource: { claude_code: amountsOf(800), codex: amountsOf(200) },
    },
    {
      date: "2026-12-09",
      bySource: { claude_code: amountsOf(400), opencode: amountsOf(0) },
    },
  ];

  it("scales each segment against the busiest day", () => {
    const columns = dayColumns(byDay);
    expect(columns[0]?.segments.map((segment) => [segment.source, segment.height])).toEqual([
      ["claude_code", 80],
      ["codex", 20],
    ]);
    expect(columns[1]?.segments.map((segment) => segment.height)).toEqual([40]);
    expect(columns[0]?.title).toBe("2026-12-08: 1,000 tokens");
  });

  it("lists the tools with tokens in the chart's order", () => {
    expect(legendSources(byDay).map((meta) => meta.label)).toEqual(["Claude Code", "Codex"]);
  });
});

describe("model and project lines", () => {
  it("sorts models by tokens and marks the unpriced ones", () => {
    const rows: UsageModelRow[] = [
      { source: "claude_code", model: "claude-opus-4-5", amounts: amountsOf(500, 1.5) },
      { source: "opencode", model: "deepseek-v4-flash", amounts: amountsOf(900) },
      { source: "codex", model: "gpt-5-codex", amounts: amountsOf(0) },
    ];
    expect(modelLines(rows, ["deepseek-v4-flash"])).toEqual([
      {
        key: "opencode:deepseek-v4-flash",
        model: "deepseek-v4-flash",
        tokens: "900",
        value: null,
        valueNote: null,
        unpriced: true,
      },
      {
        key: "claude_code:claude-opus-4-5",
        model: "claude-opus-4-5",
        tokens: "500",
        value: "$1.50",
        valueNote: null,
        unpriced: false,
      },
    ]);
  });

  it("names a Uriel project by its name and any other folder by its last part", () => {
    const rows: UsageProjectRow[] = [
      { path: "C:/work/chorus", projectId: "chorus", amounts: amountsOf(700, 2) },
      {
        path: "C:\\Users\\user\\Downloads\\experiments\\",
        projectId: null,
        amounts: amountsOf(300),
      },
    ];
    const lines = projectLines(rows, [{ id: "chorus", name: "uriel-app" }]);
    expect(lines.map((line) => line.label)).toEqual(["uriel-app", "experiments"]);
    expect(folderName("C:/work/ledgerline/")).toBe("ledgerline");
  });
});

describe("coverage text", () => {
  it("describes how a tool is read and when its records start, without the note its row shows", () => {
    const line = coverageLine(
      sourceOf("claude_code", 10, 4, {
        detail: "daily_summary",
        since: "2026-05-19",
        note: "Some days are summaries.",
      }),
    );
    expect(line).toBe("Claude Code: its own totals for the older days, records since May 19.");
  });

  it("never adds the note, whatever way the tool is read, because its row shows it", () => {
    for (const detail of ["per_message", "daily_summary", "chorus_only", "limits_only"] as const) {
      const line = coverageLine(sourceOf("codex", 10, 4, { detail, note: "A long note." }));
      expect(line).not.toContain("A long note.");
    }
  });

  it("does not repeat a note that the tool row already shows", () => {
    const line = coverageLine(
      sourceOf("antigravity", 19, 19, {
        detail: "chorus_only",
        note: "Keeps no records: only what ran through Uriel.",
      }),
    );
    expect(line).toBe("Antigravity: only turns run through Uriel.");
  });

  it("says how long ago a tool was last read", () => {
    expect(lastReadText(new Date(NOW - 120_000).toISOString(), NOW)).toBe(
      "last read 2 minutes ago",
    );
    expect(lastReadText(new Date(NOW - 30_000).toISOString(), NOW)).toBe("last read just now");
    expect(lastReadText(new Date(NOW - 3_600_000).toISOString(), NOW)).toBe("last read 1 hour ago");
    expect(lastReadText(null, NOW)).toBeNull();
  });

  it("uses the newest read, or the last scan when no tool reports one", () => {
    const older = new Date(NOW - 600_000).toISOString();
    const newer = new Date(NOW - 60_000).toISOString();
    const summary = summaryOf({
      bySource: [
        sourceOf("codex", 1, 1, { lastReadAt: older }),
        sourceOf("claude_code", 1, 1, { lastReadAt: newer }),
      ],
    });
    expect(newestRead(summary)).toBe(newer);
    const scanned = summaryOf({ scan: { running: false, lastFinishedAt: older } });
    expect(newestRead(scanned)).toBe(older);
  });
});

describe("cached share", () => {
  function amounts(overrides: Partial<UsageAmounts>): UsageAmounts {
    return { ...emptyUsageAmounts(), ...overrides };
  }

  it("is the cache read share of everything that could be cached", () => {
    const share = cachedShare(
      amounts({ inputTokens: 340, cacheReadTokens: 7518, cacheWriteTokens: 23, totalTokens: 7881 }),
    );
    expect(share).toBeCloseTo(7518 / 7881, 10);
    expect(share).toBeGreaterThan(0.9539);
    expect(share).toBeLessThan(0.954);
  });

  it("is null when nothing could be cached, including a totals-only row", () => {
    expect(cachedShare(amounts({}))).toBeNull();
    expect(cachedShare(amounts({ totalTokens: 500_000 }))).toBeNull();
  });

  it("reads 95% cached on a tool row after its sessions, and as a hero chip", () => {
    const entry = {
      ...sourceOf("claude_code", 7881, 0, {}, 3),
      amounts: amounts({
        inputTokens: 340,
        cacheReadTokens: 7518,
        cacheWriteTokens: 23,
        totalTokens: 7881,
      }),
    };
    expect(toolRows([entry])[0]?.sub).toBe("3 sessions · 95% cached");

    const summary = summaryOf({
      totals: {
        ...amounts({
          inputTokens: 340,
          cacheReadTokens: 7518,
          cacheWriteTokens: 23,
          totalTokens: 7881,
        }),
        sessions: 3,
        activeDays: 1,
        viaChorus: emptyUsageAmounts(),
      },
    });
    expect(heroChips(summary).map((chip) => chip.text)).toContain("95% of input cached");
  });

  it("hides the cached share when no input came from cache", () => {
    const entry = {
      ...sourceOf("claude_code", 100, 0, {}, 2),
      amounts: amounts({ inputTokens: 100, totalTokens: 100 }),
    };
    expect(toolRows([entry])[0]?.sub).toBe("2 sessions");
    const summary = summaryOf({
      totals: {
        ...amounts({ inputTokens: 100, totalTokens: 100 }),
        sessions: 2,
        activeDays: 1,
        viaChorus: emptyUsageAmounts(),
      },
    });
    expect(heroChips(summary).map((chip) => chip.id)).not.toContain("cached");
  });
});

describe("custom prices", () => {
  it("returns a blank table for a model without an override", () => {
    expect(priceForModel("claude-opus-4-5", {})).toEqual(EMPTY_PRICE);
  });

  it("adds one model without dropping the others", () => {
    const price: ModelPrice = {
      inputPerMillion: 15,
      outputPerMillion: 75,
      cachedInputPerMillion: 1.5,
    };
    const saved = withModelPrice({ "gpt-5-codex": price }, "claude-opus-4-5", price);
    expect(Object.keys(saved).sort()).toEqual(["claude-opus-4-5", "gpt-5-codex"]);
    expect(priceForModel("claude-opus-4-5", saved)).toEqual(price);
  });
});
