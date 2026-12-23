import { describe, expect, it } from "vitest";

import {
  assignAttemptSide,
  assignSide,
  judgeTrial,
  probabilityBetter,
  tallyTrial,
  TRIAL_KEEP_AT,
  TRIAL_MAX_PER_SIDE,
  TRIAL_MIN_PER_SIDE,
} from "./trialRule.js";

const side = (passed: number, total: number) => ({ passed, total });

interface Branch {
  readonly used: { passed: number; total: number };
  readonly heldBack: { passed: number; total: number };
  readonly likelihood: number;
}

/**
 * Walks every possible trial, weighted by how likely it is, and returns how often it keeps the lesson.
 * It judges after every single result and either side of a pair can finish first, as in the engine.
 * Exact, so the promise in the doc comment is computed and not sampled.
 */
function keepRate(usedRate: number, heldRate: number): number {
  let open: Branch[] = [{ used: side(0, 0), heldBack: side(0, 0), likelihood: 1 }];
  let kept = 0;
  const addResult = (branches: Branch[], toUsed: boolean, share: number): Branch[] => {
    const merged = new Map<string, Branch>();
    for (const branch of branches) {
      for (const passed of [1, 0]) {
        const rate = toUsed ? usedRate : heldRate;
        const likelihood = branch.likelihood * share * (passed === 1 ? rate : 1 - rate);
        const grow = (from: { passed: number; total: number }) =>
          side(from.passed + passed, from.total + 1);
        const used = toUsed ? grow(branch.used) : branch.used;
        const heldBack = toUsed ? branch.heldBack : grow(branch.heldBack);
        const { verdict } = judgeTrial({ used, heldBack });
        if (verdict === "keep") kept += likelihood;
        if (verdict !== "running") continue;
        const key = [used.passed, used.total, heldBack.passed, heldBack.total].join();
        const prior = merged.get(key)?.likelihood ?? 0;
        merged.set(key, { used, heldBack, likelihood: prior + likelihood });
      }
    }
    return [...merged.values()];
  };
  for (let pair = 0; pair < TRIAL_MAX_PER_SIDE; pair += 1) {
    const next = [true, false].flatMap((usedFirst) =>
      addResult(addResult(open, usedFirst, 0.5), !usedFirst, 1),
    );
    open = next;
  }
  return kept;
}

describe("probabilityBetter", () => {
  it("is even when neither side has a result, or both have the same", () => {
    expect(probabilityBetter(side(0, 0), side(0, 0))).toBeCloseTo(0.5, 10);
    expect(probabilityBetter(side(4, 8), side(4, 8))).toBeCloseTo(0.5, 10);
  });

  it("matches the closed form for a single success against no data", () => {
    // Beta(2, 1) against Beta(1, 1): the integral of 2x * x over [0, 1].
    expect(probabilityBetter(side(1, 1), side(0, 0))).toBeCloseTo(2 / 3, 10);
  });

  it("is symmetric", () => {
    const forward = probabilityBetter(side(9, 12), side(4, 11));
    const back = probabilityBetter(side(4, 11), side(9, 12));
    expect(forward + back).toBeCloseTo(1, 10);
  });
});

describe("judgeTrial", () => {
  it("does not decide on a perfect start before both sides have enough tasks", () => {
    const few = TRIAL_MIN_PER_SIDE - 1;
    expect(judgeTrial({ used: side(few, few), heldBack: side(0, few) }).verdict).toBe("running");
    expect(judgeTrial({ used: side(12, 12), heldBack: side(0, few) }).verdict).toBe("running");
  });

  it("keeps a clear winner and drops a clear loser", () => {
    expect(judgeTrial({ used: side(6, 6), heldBack: side(1, 6) }).verdict).toBe("keep");
    expect(judgeTrial({ used: side(1, 6), heldBack: side(5, 6) }).verdict).toBe("drop");
  });

  it("drops a lesson that never separates, and says so", () => {
    const max = TRIAL_MAX_PER_SIDE;
    const judged = judgeTrial({ used: side(11, max), heldBack: side(10, max) });
    expect(judged.verdict).toBe("drop");
    expect(judged.reason).toContain("No clear difference");
  });

  it("keeps a useless lesson less than 9% of the time, whatever the base rate", () => {
    for (const rate of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      expect(keepRate(rate, rate)).toBeLessThan(0.09);
    }
    expect(TRIAL_KEEP_AT).toBe(0.975);
  });

  it("keeps a harmful lesson less than 2% of the time", () => {
    expect(keepRate(0.35, 0.5)).toBeLessThan(0.02);
  });

  it("finds a strong lesson most of the time and a mild one less than half of it", () => {
    expect(keepRate(0.9, 0.5)).toBeGreaterThan(0.85);
    const mild = keepRate(0.7, 0.5);
    expect(mild).toBeGreaterThan(0.35);
    expect(mild).toBeLessThan(0.5);
  });
});

describe("assignSide", () => {
  it("gives every pair of tasks one of each side", () => {
    for (let pair = 0; pair < 50; pair += 1) {
      expect(assignSide("lesson-a", pair * 2)).toBe(!assignSide("lesson-a", pair * 2 + 1));
    }
  });

  it("does not always start a pair with the same side", () => {
    const starts = Array.from({ length: 200 }, (_, pair) => assignSide("lesson-a", pair * 2));
    const used = starts.filter(Boolean).length;
    expect(used).toBeGreaterThan(70);
    expect(used).toBeLessThan(130);
  });
});

describe("assignAttemptSide", () => {
  it("alternates between the attempts of one task", () => {
    const sides = [0, 1, 2, 3].map((attempt) => assignAttemptSide("l", "run/task", attempt));
    expect(sides[0]).toBe(!sides[1]);
    expect(sides[0]).toBe(sides[2]);
    expect(sides[1]).toBe(sides[3]);
  });

  it("starts with either side, depending on the task", () => {
    const starts = Array.from({ length: 200 }, (_, n) => assignAttemptSide("l", `run/${n}`, 0));
    const used = starts.filter(Boolean).length;
    expect(used).toBeGreaterThan(70);
    expect(used).toBeLessThan(130);
  });
});

describe("tallyTrial", () => {
  it("counts each side on its own", () => {
    const at = "2026-12-23T00:00:00.000Z";
    expect(
      tallyTrial([
        { key: "a", used: true, passed: true, at },
        { key: "b", used: true, passed: false, at },
        { key: "c", used: false, passed: true, at },
      ]),
    ).toEqual({ used: side(1, 2), heldBack: side(1, 1) });
  });
});
