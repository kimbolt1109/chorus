import {
  compareCosts,
  sumUsage,
  totalTokens,
  type CostComparison,
  type SideUsage,
} from "./experimentCost.js";
import {
  plannedPairCount,
  stopRuleFor,
  type ExperimentPlan,
  type ExperimentSide,
} from "./experimentPlan.js";
import { finishedOutcomes, type RunLog, type SideRecord } from "./experimentRun.js";
import {
  countPairs,
  decidePairs,
  verdictOdds,
  type ExperimentVerdict,
  type PairCounts,
} from "./pairedDecision.js";

type PerSide<T> = Readonly<Record<ExperimentSide, T>>;

export interface ExperimentReport {
  readonly name: string;
  readonly dryRun: boolean;
  /** Null while the experiment is not finished. */
  readonly verdict: ExperimentVerdict | null;
  readonly decidedAt: number | null;
  readonly finishedPairs: number;
  readonly plannedPairs: number;
  readonly counts: PairCounts;
  readonly cost: CostComparison;
  /**
   * `voided` is what spoiled pairs used, `stopped` what one side of a pair used before the run was
   * stopped; neither is counted for a side.
   */
  readonly usage: PerSide<SideUsage> & {
    readonly voided: SideUsage;
    readonly stopped: SideUsage;
  };
  /** Median per finished pair. */
  readonly minutes: PerSide<number | null>;
  readonly endings: PerSide<Partial<Record<SideRecord["ended"], number>>>;
  /** The errors behind each spoiled attempt. */
  readonly voids: PerSide<string[]>;
  readonly opened: PerSide<string[]>;
  readonly noted: PerSide<string[]>;
  readonly heldRuns: number;
  readonly followUps: number;
  readonly interrupted: number;
  /** How often this plan finds "one agent is better" when the team solves 20 points fewer tasks. */
  readonly oneAgentOdds: number;
}

const HEADLINES: Record<ExperimentVerdict, string> = {
  team_better: "The team is better on these tasks.",
  one_agent_better: "One agent is better on these tasks.",
  team_not_ahead: "The team is not clearly ahead, so the experiment gave up to save quota.",
  not_settled: "Not settled: all planned pairs are done and neither side is clearly better.",
};
const LISTED_FINDINGS = 10;

export function buildReport(
  plan: ExperimentPlan,
  log: RunLog,
  options: { readonly dryRun: boolean },
): ExperimentReport {
  const rule = stopRuleFor(plan);
  const outcomes = finishedOutcomes(log.attempts);
  const decision = decidePairs(outcomes, rule);
  const finished = log.attempts.filter((attempt) => attempt.status === "finished");
  const spoiled = log.attempts.filter((attempt) => attempt.status === "void");
  const stopped = log.attempts.filter((attempt) => attempt.status === "stopped");
  const recordsOf = (side: ExperimentSide, from = finished): SideRecord[] =>
    from.flatMap((attempt) => attempt[side] ?? []);
  const perSide = <T>(read: (records: SideRecord[], side: ExperimentSide) => T): PerSide<T> => ({
    team: read(recordsOf("team"), "team"),
    one: read(recordsOf("one"), "one"),
  });
  const findings = (kind: "opened" | "noted") =>
    perSide((records) =>
      records.flatMap(({ audit }) =>
        audit.filter((finding) => finding.kind === kind).map((finding) => finding.what),
      ),
    );
  const usage = perSide((records) => sumUsage(records.map((record) => record.usage)));
  const usageOfBoth = (attempts: typeof finished): SideUsage =>
    sumUsage(attempts.flatMap(({ team, one }) => [team, one]).flatMap((side) => side?.usage ?? []));
  const counts = countPairs(outcomes);
  return {
    name: plan.name,
    dryRun: options.dryRun,
    verdict: decision.verdict,
    decidedAt: decision.decidedAt,
    finishedPairs: outcomes.length,
    plannedPairs: plannedPairCount(plan),
    counts,
    cost: compareCosts({ ...usage, counts }),
    usage: {
      ...usage,
      voided: usageOfBoth(spoiled),
      stopped: usageOfBoth(stopped),
    },
    minutes: perSide((records) => median(records.map((record) => record.minutes))),
    endings: perSide((records) => {
      const endings: Partial<Record<SideRecord["ended"], number>> = {};
      for (const { ended } of records) endings[ended] = (endings[ended] ?? 0) + 1;
      return endings;
    }),
    voids: perSide((_, side) =>
      recordsOf(side, spoiled).flatMap(({ outsideError }) => outsideError ?? []),
    ),
    opened: findings("opened"),
    noted: findings("noted"),
    heldRuns: recordsOf("team").filter((record) => record.heldForOwner.length > 0).length,
    followUps: recordsOf("one").filter((record) => record.followUp).length,
    interrupted: log.interrupted,
    oneAgentOdds: verdictOdds(rule, { gain: -0.2, differing: 0.25 }).one_agent_better,
  };
}

/** One page for the owner. */
export function renderReport(report: ExperimentReport): string {
  const { counts } = report;
  const lines = [
    `# Team against one agent: ${report.name}`,
    ...(report.dryRun
      ? [
          "**DRY RUN. No model ran and every result below is made up. It says nothing about teams.**",
        ]
      : []),
    `**${headline(report)}**`,
    ...advice(report),
    "## What happened",
    "| both solved | only the team | only one agent | neither |\n| --- | --- | --- | --- |\n" +
      `| ${counts.both} | ${counts.onlyTeam} | ${counts.onlyOne} | ${counts.neither} |`,
    describeGain(report),
    "## What it cost",
    ...describeCost(report),
    "## How it ran",
    describeRun(report)
      .map((line) => `- ${line}`)
      .join("\n"),
    "## What this does not show",
    [
      "It holds for these tasks, models and tool versions. It says nothing about other tasks, other models or later versions.",
      `"One agent is better" is rarely reached: about ${Math.round(report.oneAgentOdds * 100)} times in 100 when the team solves 20 points fewer tasks and the sides differ on a quarter of them.`,
      "The hidden checks decide what counts as solved. Code that passes them can still be poor.",
    ]
      .map((line) => `- ${line}`)
      .join("\n"),
  ];
  return `${lines.join("\n\n")}\n`;
}

function headline(report: ExperimentReport): string {
  if (report.verdict !== null) return HEADLINES[report.verdict];
  return `No answer yet: ${report.finishedPairs} of at most ${report.plannedPairs} pairs are done.`;
}

function advice(report: ExperimentReport): string[] {
  const { verdict, cost } = report;
  if (verdict === "team_better") {
    const sentence = "The gain shown is usually too large after an early stop.";
    return [`Better is not yet worth it: see what it cost. ${sentence}`];
  }
  if (verdict !== "team_not_ahead" && verdict !== "not_settled") return [];
  return cost.factor !== null && cost.factor <= 1
    ? ["Neither side is shown to be better, and the team cost no more here."]
    : ["Use one agent: it is cheaper. This is a cost decision, not proof that it is better."];
}

function describeGain({ counts, cost, finishedPairs }: ExperimentReport): string {
  if (finishedPairs === 0) return "No pair has finished.";
  const difference = counts.onlyTeam - counts.onlyOne;
  const range = `${points(cost.gain.low)} to ${points(cost.gain.high)} points`;
  return `Over ${finishedPairs} ${finishedPairs === 1 ? "pair" : "pairs"} the team is at ${points(difference / finishedPairs)} points against one agent. The true gain is probably somewhere from ${range}.`;
}

function describeCost(report: ExperimentReport): string[] {
  const { cost, usage } = report;
  if (report.finishedPairs === 0) return ["Nothing yet."];
  const hasValue = usage.team.valueUsd !== null && usage.one.valueUsd !== null;
  const row = (label: string, side: SideUsage, perSolved: CostComparison["perSolved"]["team"]) =>
    `| ${[
      label,
      formatCount(side.freshInputTokens),
      formatCount(side.cachedInputTokens),
      formatCount(side.outputTokens),
      ...(hasValue ? [formatUsd(side.valueUsd ?? 0)] : []),
      perSolved === null
        ? "none solved"
        : hasValue
          ? formatUsd(perSolved.valueUsd ?? 0)
          : `${formatCount(perSolved.tokens)} tokens`,
    ].join(" | ")} |`;
  const heads = [
    "side",
    "new input",
    "cached input",
    "output",
    ...(hasValue ? ["value at API prices"] : []),
    "per solved task",
  ];
  const unpriced = [...new Set([...usage.team.unpricedModels, ...usage.one.unpricedModels])];
  return [
    [
      `| ${heads.join(" | ")} |`,
      `| ${heads.map(() => "---").join(" | ")} |`,
      row("team", usage.team, cost.perSolved.team),
      row("one agent", usage.one, cost.perSolved.one),
    ].join("\n"),
    hasValue
      ? "Tokens of all agents of a side count, whether or not they helped. The value is approximate: cache writes are priced as input, and it is not what a subscription costs."
      : `Tokens of all agents of a side count, whether or not they helped. No price is known for ${unpriced.join(", ")}, so there is no value.`,
    describePrice(cost),
  ];
}

function describePrice({ factor, basis, extraSolved }: CostComparison): string {
  const times =
    factor === null
      ? "One agent recorded no cost, so the two cannot be compared."
      : `The team cost ${round(factor)} times what one agent costs${basis === "tokens" ? ", counted in tokens" : ""}.`;
  switch (extraSolved.kind) {
    case "unknown":
      return times;
    case "no_gain":
      return `${times} The team solved no more tasks, so there is no gain to price.`;
    case "costs_no_more":
      return `${times} The team costs no more and solves more.`;
    case "at_least":
      return `${times} One more solved task costs at least ${round(extraSolved.low)} runs of one agent; no upper limit can be given.`;
    case "range":
      return `${times} Use the team when a solved task of this kind is worth more to you than ${round(extraSolved.low)} to ${round(extraSolved.high)} runs of one agent.`;
  }
}

function describeRun(report: ExperimentReport): string[] {
  const { voids, minutes, opened, noted, endings } = report;
  const times = (count: number): string => `${count} ${count === 1 ? "time" : "times"}`;
  const voided = totalTokens(report.usage.voided);
  const lines = [
    `How the team ended: ${describeEndings(endings.team)}. One agent: ${describeEndings(endings.one)}.`,
    `Middle time for a task: ${formatMinutes(minutes.team)} for the team, ${formatMinutes(minutes.one)} for one agent.`,
    `Pairs run again after a provider, quota or network error: ${times(voids.team.length)} on the team side, ${times(voids.one.length)} on the side of one agent. They used ${formatCount(voided)} tokens, which are not in the table.`,
    `One agent was told ${times(report.followUps)} that the project check failed, and could repair its work once.`,
  ];
  if (report.heldRuns > 0) {
    lines.push(
      `${report.heldRuns} team results would have waited for your approval, because a helper had weakened a test. They were graded all the same.`,
    );
  }
  if (report.interrupted > 0) {
    lines.push(
      `${times(report.interrupted)} a pair was started and never ended, because the run was stopped. It ran again from the start. The side that had finished used ${formatCount(totalTokens(report.usage.stopped))} tokens, which are not in the table.`,
    );
  }
  for (const [side, name] of [
    ["team", "The team"],
    ["one", "One agent"],
  ] as const) {
    if (opened[side].length > 0) {
      lines.push(
        `${name} opened the original project or the experiment folder, so that task counts as not solved: ${listFindings(opened[side])}`,
      );
    }
    if (noted[side].length > 0) {
      lines.push(
        `${name} downloaded or looked up something, for you to judge: ${listFindings(noted[side])}`,
      );
    }
  }
  lines.push(
    "Lean team agents were off on both sides, so both loaded the same tools. In daily use a team may start lean and cost less.",
  );
  return lines;
}

const ENDING_NAMES: Record<SideRecord["ended"], string> = {
  delivered: "delivered",
  failed: "failed",
  escalated: "stuck, waiting for you",
  asked_for_help: "asked a question",
  time_limit: "out of time",
};

function describeEndings(endings: Partial<Record<SideRecord["ended"], number>>): string {
  const parts = Object.entries(ENDING_NAMES).flatMap(([ended, name]) => {
    const count = endings[ended as SideRecord["ended"]] ?? 0;
    return count === 0 ? [] : [`${count} ${name}`];
  });
  return parts.length === 0 ? "nothing yet" : parts.join(", ");
}

function listFindings(findings: readonly string[]): string {
  const shown = findings.slice(0, LISTED_FINDINGS).map((finding) => {
    const plain = finding.replace(/\s+/g, " ").replaceAll("`", "'");
    return `\`${plain}\``;
  });
  const more = findings.length - shown.length;
  return `${shown.join("; ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const upper = sorted[Math.floor(sorted.length / 2)];
  const lower = sorted[Math.floor((sorted.length - 1) / 2)];
  return upper === undefined || lower === undefined ? null : (upper + lower) / 2;
}

function points(share: number): string {
  const rounded = Math.round(share * 100);
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

function round(value: number): string {
  return String(value >= 10 ? Math.round(value) : Math.round(value * 10) / 10);
}

function formatCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function formatMinutes(value: number | null): string {
  return value === null ? "unknown" : `${round(value)} min`;
}
