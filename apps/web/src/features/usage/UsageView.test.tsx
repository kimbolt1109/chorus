import type { ClientFrame, UsageSummary, UsageSummaryRange } from "@chorus/core";
import { emptyUsageAmounts } from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { UsageView } from "./UsageView";

type Request = Extract<ClientFrame, { t: "req" }>;

const NOW = Date.now();

function summaryFixture(range: UsageSummaryRange = "7d"): UsageSummary {
  const claude = {
    ...emptyUsageAmounts(),
    inputTokens: 160_000,
    outputTokens: 40_000,
    cacheReadTokens: 560_000,
    cacheWriteTokens: 40_000,
    totalTokens: 800_000,
    valueUsd: 12.5,
  };
  const antigravity = {
    ...emptyUsageAmounts(),
    inputTokens: 40_000,
    outputTokens: 10_000,
    cacheReadTokens: 140_000,
    cacheWriteTokens: 10_000,
    totalTokens: 200_000,
  };
  const totals = {
    ...emptyUsageAmounts(),
    inputTokens: 200_000,
    outputTokens: 50_000,
    cacheReadTokens: 700_000,
    cacheWriteTokens: 50_000,
    totalTokens: 1_000_000,
    valueUsd: 12.5,
    sessions: 14,
    activeDays: 2,
    viaChorus: { ...emptyUsageAmounts(), totalTokens: 250_000 },
  };
  const coverage = {
    since: null,
    lastReadAt: new Date(NOW - 120_000).toISOString(),
    viaChorusExactSince: null,
    note: null,
  };
  return {
    range,
    generatedAt: new Date(NOW).toISOString(),
    totals,
    bySource: [
      {
        source: "claude_code",
        amounts: claude,
        viaChorus: { ...emptyUsageAmounts(), totalTokens: 200_000 },
        sessions: 10,
        coverage: { ...coverage, detail: "per_message" },
      },
      {
        source: "antigravity",
        amounts: antigravity,
        viaChorus: antigravity,
        sessions: 4,
        coverage: {
          ...coverage,
          lastReadAt: null,
          detail: "chorus_only",
          note: "Keeps no records: only what ran through Uriel.",
        },
      },
    ],
    byDay: [
      { date: "2026-12-08", bySource: { claude_code: claude } },
      { date: "2026-12-09", bySource: { claude_code: { ...claude, totalTokens: 200_000 } } },
    ],
    byModel: [
      { source: "claude_code", model: "claude-opus-4-5", amounts: claude },
      { source: "antigravity", model: "gemini-4-neon-high", amounts: antigravity },
    ],
    byProject: [
      {
        path: "C:/work/chorus",
        projectId: "chorus",
        amounts: totals,
      },
    ],
    unpricedModels: ["gemini-4-neon-high"],
    scan: { running: false, lastFinishedAt: new Date(NOW - 120_000).toISOString() },
  };
}

function emptySummary(range: UsageSummaryRange): UsageSummary {
  return {
    ...summaryFixture(range),
    totals: { ...emptyUsageAmounts(), sessions: 0, activeDays: 0, viaChorus: emptyUsageAmounts() },
    bySource: [],
    byDay: [],
    byModel: [],
    byProject: [],
    unpricedModels: [],
  };
}

async function mountUsage(first: UsageSummary = summaryFixture("7d")) {
  const fixture = rpcFixture();
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>
          <UsageView />
        </ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );
  await act(async () => {
    fixture.socket().open();
  });
  await respondToLatest(fixture, "usage.summary", first);
  return { ...fixture, user: userEvent.setup() };
}

async function respondToLatest(
  rig: ReturnType<typeof rpcFixture>,
  method: string,
  result: unknown,
) {
  const last = rig.frames
    .filter((frame): frame is Request => frame.t === "req" && frame.method === method)
    .at(-1);
  await act(async () => {
    if (last) rig.socket().receive({ t: "res", id: last.id, ok: true, result });
  });
  return last;
}

function requestsFor(rig: ReturnType<typeof rpcFixture>, method: string): Request[] {
  return rig.frames.filter(
    (frame): frame is Request => frame.t === "req" && frame.method === method,
  );
}

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  // The usage page reads preferences and the shell; no shell snapshot is needed here.
  vi.spyOn(window, "matchMedia").mockImplementation((media) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UsageView", () => {
  it("shows the total, its value at API prices and the share through Uriel", async () => {
    await mountUsage();
    const hero = await screen.findByRole("region", { name: "Everything on this PC" });
    expect(within(hero).getByText("1,000,000")).toBeTruthy();
    expect(within(hero).getByText("$12.50")).toBeTruthy();
    expect(within(hero).getByText("25% through Uriel")).toBeTruthy();
    expect(within(hero).getByText("14 sessions")).toBeTruthy();
    expect(within(hero).getByText("74% of input cached")).toBeTruthy();
  });

  it("lists each tool with its share through Uriel and the note for one that keeps no records", async () => {
    await mountUsage();
    const tools = await screen.findByRole("region", { name: "By tool" });
    expect(within(tools).getByText("25% through Uriel · 10 sessions · 74% cached")).toBeTruthy();
    expect(within(tools).getByText("Keeps no records: only what ran through Uriel.")).toBeTruthy();
  });

  it("asks for the range that is picked and marks it as pressed", async () => {
    const rig = await mountUsage();
    await screen.findByRole("region", { name: "Everything on this PC" });
    await rig.user.click(screen.getByRole("button", { name: "30 days" }));
    const last = requestsFor(rig, "usage.summary").at(-1);
    expect(last?.params).toEqual({ range: "30d" });
    await respondToLatest(rig, "usage.summary", summaryFixture("30d"));
    expect(screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("opens the price dialog from the set-a-price action of an unpriced model", async () => {
    const rig = await mountUsage();
    const action = await screen.findByRole("button", {
      name: "Set a price for gemini-4-neon-high",
    });
    await rig.user.click(action);
    expect(await screen.findByText("Edit price")).toBeTruthy();
  });

  it("rescans through usage.rescan and reads the summary again", async () => {
    const rig = await mountUsage();
    await screen.findByRole("region", { name: "By tool" });
    const before = requestsFor(rig, "usage.summary").length;
    await rig.user.click(screen.getByRole("button", { name: "Rescan" }));
    const rescan = requestsFor(rig, "usage.rescan").at(-1);
    expect(rescan?.params).toEqual({});
    await respondToLatest(rig, "usage.rescan", { running: false, lastFinishedAt: null });
    expect(requestsFor(rig, "usage.summary").length).toBeGreaterThan(before);
  });

  it("says so and hides the chart when the range has no records", async () => {
    const rig = await mountUsage();
    await screen.findByRole("region", { name: "By tool" });
    await rig.user.click(screen.getByRole("button", { name: "Today" }));
    await respondToLatest(rig, "usage.summary", emptySummary("today"));
    expect(await screen.findByText("No usage recorded in this range.")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /Tokens per day/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "By model" })).toBeNull();
  });

  it("shows the daily chart with a column for each day that has tokens", async () => {
    await mountUsage();
    const chart = await screen.findByRole("img", { name: /Tokens per day for last 7 days/ });
    expect(chart.children).toHaveLength(2);
  });

  describe("a dollar value that prices only part of a row", () => {
    /** Codex: 5.80b tokens, of which only 462m are split into kinds; the dollars cover those. */
    const partlyPriced = {
      ...emptyUsageAmounts(),
      inputTokens: 262_000_000,
      outputTokens: 30_000_000,
      cacheReadTokens: 160_000_000,
      cacheWriteTokens: 10_000_000,
      totalTokens: 5_804_475_601,
      valueUsd: 88.77,
    };

    function withPartlyPricedCodex(): UsageSummary {
      const base = summaryFixture("all");
      return {
        ...base,
        bySource: [
          ...base.bySource,
          {
            source: "codex",
            amounts: partlyPriced,
            viaChorus: emptyUsageAmounts(),
            sessions: 447,
            coverage: {
              since: null,
              lastReadAt: null,
              viaChorusExactSince: null,
              note: null,
              detail: "per_message",
            },
          },
        ],
        byModel: [
          ...base.byModel,
          { source: "codex", model: "gpt-6.1-sol", amounts: partlyPriced },
        ],
        byProject: [
          ...base.byProject,
          { path: "C:/work/ledgerline", projectId: null, amounts: partlyPriced },
        ],
      };
    }

    it("shows the dollar value with a line saying how many tokens it covers, on a tool row", async () => {
      await mountUsage(withPartlyPricedCodex());

      const tools = await screen.findByRole("region", { name: "By tool" });
      expect(within(tools).getByText("5,804,475,601")).toBeTruthy();
      expect(within(tools).getByText("$88.77")).toBeTruthy();
      expect(within(tools).getByText("for 462m of 5.80b tokens")).toBeTruthy();
    });

    it("shows the same line on a model row and on a project row", async () => {
      await mountUsage(withPartlyPricedCodex());

      const models = await screen.findByRole("region", { name: "By model" });
      expect(within(models).getByText("for 462m of 5.80b tokens")).toBeTruthy();
      const projects = screen.getByRole("region", { name: "By project" });
      expect(within(projects).getByText("for 462m of 5.80b tokens")).toBeTruthy();
    });

    it("adds no line to a row whose tokens are all split", async () => {
      await mountUsage();

      const tools = await screen.findByRole("region", { name: "By tool" });
      expect(within(tools).getByText("$12.50")).toBeTruthy();
      expect(within(tools).queryByText(/^for .* tokens$/)).toBeNull();
    });
  });

  describe("tokens a tool only keeps as totals", () => {
    const claudeNote =
      "Includes 300,000 tokens from Sep 23 to Sep 23 that Claude Code has since deleted, taken from its own daily totals.";
    const codexNote =
      "Includes 500,000 tokens from 40 threads whose records Codex has since deleted or cut short, taken from its own per-thread totals and counted on the day each thread began: no input, output or cache split and no dollar value.";

    /** The fixture plus older Claude Code days and Codex threads, each known only as a total. */
    function withTotalsOnly(): UsageSummary {
      const base = summaryFixture("90d");
      const [claude, ...others] = base.bySource;
      if (claude === undefined) throw new Error("the fixture has a Claude Code entry");
      const coverage = { since: null, lastReadAt: null, viaChorusExactSince: null };
      return {
        ...base,
        totals: {
          ...base.totals,
          totalTokens: base.totals.totalTokens + 800_000,
          sessions: base.totals.sessions + 40,
          activeDays: 4,
        },
        bySource: [
          {
            ...claude,
            amounts: { ...claude.amounts, totalTokens: claude.amounts.totalTokens + 300_000 },
            coverage: {
              ...claude.coverage,
              since: "2026-09-23",
              detail: "daily_summary",
              note: claudeNote,
            },
          },
          {
            source: "codex",
            amounts: { ...emptyUsageAmounts(), totalTokens: 500_000 },
            viaChorus: emptyUsageAmounts(),
            sessions: 40,
            coverage: {
              ...coverage,
              since: "2026-10-02",
              detail: "daily_summary",
              note: codexNote,
            },
          },
          ...others,
        ],
        byDay: [
          {
            date: "2026-09-23",
            bySource: { claude_code: { ...emptyUsageAmounts(), totalTokens: 300_000 } },
          },
          {
            date: "2026-10-02",
            bySource: { codex: { ...emptyUsageAmounts(), totalTokens: 500_000 } },
          },
          ...base.byDay,
        ],
      };
    }

    it("shows the total, one chip for both tools' totals-only tokens, and a column for each day", async () => {
      await mountUsage(withTotalsOnly());

      const hero = await screen.findByRole("region", { name: "Everything on this PC" });
      expect(within(hero).getByText("1,800,000")).toBeTruthy();
      expect(within(hero).getByText("totals only 800,000")).toBeTruthy();
      const chart = screen.getByRole("img", { name: /Tokens per day for last 90 days/ });
      expect(chart.children).toHaveLength(4);
    });

    it("shows each tool's own note on its row", async () => {
      await mountUsage(withTotalsOnly());

      const tools = await screen.findByRole("region", { name: "By tool" });
      expect(within(tools).getByText(claudeNote)).toBeTruthy();
      expect(within(tools).getByText(codexNote)).toBeTruthy();
      expect(within(tools).getByText("40 sessions", { exact: false })).toBeTruthy();
    });

    it("says in the list of sources how each tool's older tokens are known", async () => {
      const rig = await mountUsage(withTotalsOnly());
      await screen.findByRole("region", { name: "By tool" });

      await rig.user.click(screen.getByRole("button", { name: /Where these numbers come from/ }));

      expect(
        screen.getByText("Claude Code: its own totals for the older days, records since Sep 23."),
      ).toBeTruthy();
      expect(
        screen.getByText("Codex: its own totals for the older days, records since Oct 2."),
      ).toBeTruthy();
      // Each note is shown once, on its tool's row, and not repeated in this list.
      expect(screen.getAllByText(claudeNote)).toHaveLength(1);
      expect(screen.getAllByText(codexNote)).toHaveLength(1);
    });
  });
});
