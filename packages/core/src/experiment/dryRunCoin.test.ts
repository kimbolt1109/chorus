import { describe, expect, it } from "vitest";

import { planInput } from "./experiment.fixtures.js";
import { drySolves } from "./dryRunCoin.js";
import { ExperimentPlanSchema, orderPairs, stopRuleFor } from "./experimentPlan.js";
import { decidePairs, type ExperimentVerdict } from "./pairedDecision.js";

/** One whole experiment with made-up results, decided pair by pair as a real one is. */
function tryExperiment(
  seed: string,
  rates: { one: number; team: number },
  passes: number,
): ExperimentVerdict | null {
  const plan = ExperimentPlanSchema.parse(planInput(20, { seed, passes }));
  const outcomes = [];
  for (const { index } of orderPairs(plan)) {
    outcomes.push({
      team: drySolves(seed, index, "team", rates.team),
      one: drySolves(seed, index, "one", rates.one),
    });
    const { verdict } = decidePairs(outcomes, stopRuleFor(plan));
    if (verdict !== null) return verdict;
  }
  return null;
}

function countVerdicts(rates: { one: number; team: number }, passes: number) {
  const verdicts = Array.from({ length: 200 }, (_, seed) =>
    tryExperiment(`seed-${seed}`, rates, passes),
  );
  return (wanted: ExperimentVerdict) => verdicts.filter((verdict) => verdict === wanted).length;
}

describe("the made-up results of a dry run", () => {
  it("are the same for the same seed and come about as often as asked", () => {
    const solved = (rate: number) =>
      Array.from({ length: 5000 }, (_, index) => drySolves("s", index, "team", rate)).filter(
        Boolean,
      ).length / 5000;
    expect(drySolves("s", 7, "one", 0.5)).toBe(drySolves("s", 7, "one", 0.5));
    expect(solved(0)).toBe(0);
    expect(solved(1)).toBe(1);
    expect(solved(0.5)).toBeCloseTo(0.5, 1);
    expect(solved(0.9)).toBeCloseTo(0.9, 1);
  });

  it.each([3, 4])("call a winner between equal sides in at most 5%% of 20 x %i runs", (passes) => {
    const count = countVerdicts({ one: 0.5, team: 0.5 }, passes);
    expect(count("team_better") + count("one_agent_better")).toBeLessThanOrEqual(10);
  });

  it.each([3, 4])(
    "usually call a team that solves 90%% instead of 50%% in 20 x %i runs",
    (passes) => {
      expect(countVerdicts({ one: 0.5, team: 0.9 }, passes)("team_better")).toBeGreaterThan(180);
    },
  );
});
