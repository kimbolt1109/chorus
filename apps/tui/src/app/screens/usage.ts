import type { UsageAmounts, UsageSummary, UsageSummaryRange } from "@chorus/core";

import { createListScreen, type ListAction, type ListScreenSpec } from "./listScreen.js";
import { compact, grouped, usd } from "./format.js";
import type { Screen, ScreenHost } from "./types.js";

interface UsageData {
  readonly summary: UsageSummary;
  readonly range: UsageSummaryRange;
}

const RANGES: readonly UsageSummaryRange[] = ["today", "7d", "30d", "90d", "all"];

function amountsLine(label: string, amounts: UsageAmounts): string {
  return `${label.padEnd(14)} ${compact(amounts.totalTokens).padStart(7)} tok · ${usd(amounts.valueUsd).padStart(8)} · in ${compact(amounts.inputTokens)} out ${compact(amounts.outputTokens)}`;
}

function detail(data: UsageData): string[] {
  const summary = data.summary;
  const totals = summary.totals;
  const lines = [
    `Range ${summary.range} · generated ${summary.generatedAt.slice(0, 16).replace("T", " ")}`,
    "",
    `Total ${grouped(totals.totalTokens)} tokens · ${usd(totals.valueUsd)} at API prices`,
    `Ran through Uriel: ${grouped(totals.viaChorus.totalTokens)} tokens (${usd(totals.viaChorus.valueUsd)})`,
    `${totals.sessions} sessions over ${totals.activeDays} active day(s)`,
    "",
    "By tool:",
    ...summary.bySource.map((source) => amountsLine(source.source, source.amounts)),
    "",
    "By model:",
    ...summary.byModel
      .slice(0, 8)
      .map((row) => amountsLine(`${row.source}/${row.model}`.slice(0, 14), row.amounts)),
  ];
  if (summary.byDay.length > 0) {
    lines.push("", "By day:");
    const peak = Math.max(
      ...summary.byDay.map((day) =>
        Object.values(day.bySource).reduce((sum, amount) => sum + (amount?.totalTokens ?? 0), 0),
      ),
    );
    for (const day of summary.byDay.slice(-10)) {
      const value = Object.values(day.bySource).reduce(
        (sum, amount) => sum + (amount?.totalTokens ?? 0),
        0,
      );
      const cells = peak === 0 ? 0 : Math.round((value / peak) * 20);
      lines.push(`  ${day.date} ${"█".repeat(cells).padEnd(20, "░")} ${compact(value)}`);
    }
  }
  if (summary.unpricedModels.length > 0) {
    lines.push("", `Unpriced models: ${summary.unpricedModels.join(", ")}`);
  }
  if (summary.scan.running) lines.push("", "A rescan is running…");
  lines.push("", "1 today · 2 7d · 3 30d · 4 90d · 5 all · s rescan");
  return lines;
}

export function createUsageScreen(host: ScreenHost): Screen {
  let range: UsageSummaryRange = "7d";
  let refresh: (() => Promise<void>) | null = null;

  const spec: ListScreenSpec<UsageData> = {
    id: "usage",
    title: "Usage",
    help: "1-5 range · s rescan · j/k select · r refresh",

    async load() {
      const summary = await host.client.request("usage.summary", { range });
      return { summary, range };
    },

    sections(_host, data) {
      const summary = data.summary;
      return [
        {
          title: `By tool (${summary.bySource.length})`,
          rows: summary.bySource.map((source) => ({
            id: `src:${source.source}`,
            label: source.source.replace("_", " "),
            meta: `${compact(source.amounts.totalTokens)} tok`,
            badge: usd(source.amounts.valueUsd),
            tone: "accent" as const,
          })),
        },
        {
          title: `By model (${summary.byModel.length})`,
          rows: summary.byModel.slice(0, 20).map((row) => ({
            id: `model:${row.source}:${row.model}`,
            label: row.model,
            meta: `${row.source} · ${compact(row.amounts.totalTokens)} tok`,
            badge: usd(row.amounts.valueUsd),
            tone: "muted" as const,
          })),
        },
      ];
    },

    detail(_host, data) {
      return detail(data);
    },

    actions: RANGES.map((candidate, index): ListAction<UsageData> => ({
      key: String(index + 1),
      label: `Range ${candidate}`,
      async run(screenHost) {
        range = candidate;
        await refresh?.();
        screenHost.toast("info", `Usage range: ${candidate}`);
      },
    })).concat([
      {
        key: "s",
        label: "Rescan",
        async run(screenHost: ScreenHost) {
          await screenHost.client.request("usage.rescan", {});
          screenHost.toast("success", "Rescan started.");
          await refresh?.();
        },
      },
    ]),
  };

  // The list screen's refresh is private; the range actions run it through this hook.
  const base = createListScreen(host, spec);
  refresh = async () => {
    await base.enter();
  };

  return {
    ...base,
    async enter() {
      await base.enter();
    },
  };
}
