import { describe, expect, it } from "vitest";

import { planInput } from "./experiment.fixtures.js";
import { ExperimentPlanSchema, orderPairs } from "./experimentPlan.js";
import { buildReport, renderReport } from "./experimentReport.js";
import type { AttemptRecord, RunLog, SideRecord } from "./experimentRun.js";

const plan = ExperimentPlanSchema.parse(planInput(20));
const PAIRS = orderPairs(plan);

const side = (
  solved: boolean,
  tokens: number,
  overrides: Partial<SideRecord> = {},
): SideRecord => ({
  ended: "delivered",
  detail: null,
  outsideError: null,
  quotaSpent: false,
  solved,
  followUp: false,
  heldForOwner: [],
  audit: [],
  usage: {
    freshInputTokens: tokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    valueUsd: tokens / 1000,
    unpricedModels: [],
  },
  minutes: tokens / 1000,
  ...overrides,
});

const attempt = (
  index: number,
  team: SideRecord | null,
  one: SideRecord | null,
  status: AttemptRecord["status"] = "finished",
): AttemptRecord => ({
  type: "attempt",
  index,
  taskId: PAIRS[index - 1]?.taskId ?? "?",
  status,
  team,
  one,
  startedAt: "2026-12-27T10:00:00.000Z",
  endedAt: "2026-12-27T11:00:00.000Z",
});

/** `wins` pairs only the team solved, then `same` pairs both solved; a team costs 4 times as much. */
const log = (wins: number, same: number, more: AttemptRecord[] = []): RunLog => ({
  attempts: [
    ...Array.from({ length: wins }, (_, i) => attempt(i + 1, side(true, 4000), side(false, 1000))),
    ...Array.from({ length: same }, (_, i) =>
      attempt(wins + i + 1, side(true, 4000), side(true, 1000)),
    ),
    ...more,
  ],
  interrupted: 0,
});

const textOf = (runLog: RunLog, dryRun = false) =>
  renderReport(buildReport(plan, runLog, { dryRun }));

describe("the report of an experiment", () => {
  it("names the winner, the counts and the range of the gain, and warns of the early stop", () => {
    const report = buildReport(plan, log(8, 0), { dryRun: false });
    expect(report.verdict).toBe("team_better");
    expect(report.counts).toEqual({ both: 0, onlyTeam: 8, onlyOne: 0, neither: 0 });
    const text = renderReport(report);
    expect(text).toContain("The team is better on these tasks.");
    expect(text).toContain("The gain shown is usually too large after an early stop.");
    expect(text).toContain("| 0 | 8 | 0 | 0 |");
  });

  it("keeps better and worth it apart, and prices one more solved task as a range", () => {
    const text = textOf(log(8, 0));
    expect(text).toContain("4 times what one agent costs");
    expect(text).toMatch(
      /Use the team when a solved task of this kind is worth more to you than \d+(\.\d+)? to \d+(\.\d+)? runs of one agent\./,
    );
  });

  it("calls a tie a cost decision, never equal", () => {
    const text = textOf(log(0, 30));
    expect(text).toContain("The team is not clearly ahead");
    expect(text).toContain(
      "Use one agent: it is cheaper. This is a cost decision, not proof that it is better.",
    );
    expect(text).not.toMatch(/equal|equally|the same quality/i);
    expect(text).toContain("no gain to price");
  });

  it("says how rarely the verdict for one agent is reached", () => {
    expect(textOf(log(0, 30))).toContain(
      '"One agent is better" is rarely reached: about 24 times in 100 when the team solves 20 points fewer tasks',
    );
  });

  it("gives no answer while pairs are missing", () => {
    const text = textOf(log(2, 3));
    expect(text).toContain("No answer yet: 5 of at most 80 pairs are done.");
    expect(text).not.toContain("Use one agent: it is cheaper");
  });

  it("lists voids for each side and leaves their cost out of the comparison", () => {
    const spoiled = side(false, 9000, { ended: "failed", outsideError: "usage limit reached" });
    const voided = attempt(6, spoiled, null, "void");
    const report = buildReport(plan, log(2, 3, [voided]), { dryRun: false });
    expect(report.voids).toEqual({ team: ["usage limit reached"], one: [] });
    expect(report.usage.team.freshInputTokens).toBe(20_000);
    expect(report.usage.voided.freshInputTokens).toBe(9000);
    expect(renderReport(report)).toContain("1 time on the team side, 0 times on the side of one");
  });

  it("tells what one side had used when the run was stopped before the other was done", () => {
    const stopped = attempt(6, null, side(true, 7000), "stopped");
    const report = buildReport(
      plan,
      { ...log(2, 3, [stopped]), interrupted: 1 },
      { dryRun: false },
    );
    expect(report.finishedPairs).toBe(5);
    expect(report.usage.one.freshInputTokens).toBe(5000);
    const text = renderReport(report);
    expect(text).toContain("1 time a pair was started and never ended");
    expect(text).toContain("The side that had finished used 7,000 tokens");
  });

  it("counts an error against the side that met it the third time", () => {
    const spoiled = side(true, 1000, { ended: "failed", outsideError: "no network" });
    const report = buildReport(plan, log(0, 0, [attempt(1, spoiled, side(true, 1000))]), {
      dryRun: false,
    });
    expect(report.counts.onlyOne).toBe(1);
  });

  it("says who opened the answer and quotes what it did", () => {
    const opened = side(true, 4000, { audit: [{ kind: "opened", what: "cat C:/work/shop/x" }] });
    const text = textOf(log(0, 2, [attempt(3, opened, side(true, 1000))]));
    expect(text).toContain("cat C:/work/shop/x");
    expect(text).toContain("counts as not solved");
  });

  it("tells how the sides ended when they did not deliver", () => {
    const late = side(false, 4000, { ended: "time_limit" });
    const asked = side(false, 1000, { ended: "asked_for_help" });
    const report = buildReport(plan, log(0, 2, [attempt(3, late, asked)]), { dryRun: false });
    expect(report.endings.team).toMatchObject({ delivered: 2, time_limit: 1 });
    expect(report.endings.one).toMatchObject({ delivered: 2, asked_for_help: 1 });
  });

  it("shows tokens only when a model has no price", () => {
    const unpriced = side(true, 4000);
    const priceless = {
      ...unpriced,
      usage: { ...unpriced.usage, valueUsd: null, unpricedModels: ["mystery"] },
    };
    const text = textOf(log(0, 0, [attempt(1, priceless, side(true, 1000))]));
    expect(text).toContain("No price is known for mystery");
    expect(text).not.toContain("$");
  });

  it("says that lean agents were off and what the result does not show", () => {
    const text = textOf(log(8, 0));
    expect(text).toContain("Lean team agents were off on both sides");
    expect(text).toContain("other tasks, other models or later versions");
  });

  it("marks a dry run, whose results are made up", () => {
    expect(textOf(log(8, 0), true)).toContain("DRY RUN");
    expect(textOf(log(8, 0))).not.toContain("DRY RUN");
  });

  it("gives the median minutes of each side", () => {
    expect(buildReport(plan, log(1, 2), { dryRun: false }).minutes).toEqual({ team: 4, one: 1 });
    expect(buildReport(plan, log(0, 0), { dryRun: false }).minutes).toEqual({
      team: null,
      one: null,
    });
  });
});
