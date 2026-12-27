import { describe, expect, it } from "vitest";

import {
  countPairs,
  decidePairs,
  gainInterval,
  verdictOdds,
  type PairOutcome,
  type StopRule,
} from "./pairedDecision.js";

const LONG: StopRule = { kind: "open_ended", maxPairs: 80, giveUp: "not_ahead" };
const LONG_TWO_WAY: StopRule = { ...LONG, giveUp: "level" };
const SHORT: StopRule = { kind: "fixed", maxPairs: 60, giveUp: "not_ahead" };

const T: PairOutcome = { team: true, one: false };
const O: PairOutcome = { team: false, one: true };
const SAME: PairOutcome = { team: true, one: true };

/** `losses` one-agent pairs first, so no earlier point of the row is already decided for the team. */
function pairs(wins: number, losses: number, same = 0): PairOutcome[] {
  return [
    ...Array<PairOutcome>(same).fill(SAME),
    ...Array<PairOutcome>(losses).fill(O),
    ...Array<PairOutcome>(wins).fill(T),
  ];
}

const verdictOf = (outcomes: PairOutcome[], rule: StopRule) => decidePairs(outcomes, rule).verdict;

describe("the open-ended rule", () => {
  it("needs 8, 10, 12, 14, 16, 18 and 20 wins for 0 to 6 losses, and one fewer is not enough", () => {
    [8, 10, 12, 14, 16, 18, 20].forEach((wins, losses) => {
      expect(verdictOf(pairs(wins, losses), LONG)).toBe("team_better");
      expect(verdictOf(pairs(wins - 1, losses), LONG)).toBeNull();
    });
  });

  it("gives the mirrored verdict when the sides are swapped", () => {
    const swapped = pairs(12, 2).map(({ team, one }) => ({ team: one, one: team }));
    expect(verdictOf(swapped, LONG)).toBe("one_agent_better");
  });

  it("does not count pairs in which both sides did the same", () => {
    expect(verdictOf(pairs(8, 0, 20), LONG)).toBe("team_better");
  });

  it("stops at exactly 30 pairs when the team is not ahead", () => {
    expect(verdictOf(pairs(3, 3, 24), LONG)).toBe("team_not_ahead");
    expect(verdictOf(pairs(3, 3, 23), LONG)).toBeNull();
    expect(verdictOf(pairs(4, 3, 23), LONG)).toBeNull();
  });

  it("stops at exactly 50 pairs when the team is ahead by three or less", () => {
    expect(verdictOf(pairs(6, 3, 41), LONG)).toBe("team_not_ahead");
    expect(verdictOf(pairs(7, 3, 40), LONG)).toBeNull();
  });

  it("goes on from the same counts when the owner continues after giving up", () => {
    const atThirty = pairs(3, 3, 24);
    expect(verdictOf([...atThirty, T], LONG)).toBeNull();
    expect(verdictOf([...atThirty, ...pairs(11, 0)], LONG)).toBe("team_better");
  });

  it("calls the last planned pair without a winner not settled, never equal", () => {
    expect(verdictOf(pairs(10, 5, 65), LONG)).toBe("not_settled");
    expect(verdictOf(pairs(0, 0, 80), LONG)).toBe("not_settled");
  });

  it("keeps the verdict of the pair that reached the line", () => {
    const decided = decidePairs([...pairs(8, 0), O, O, O], LONG);
    expect(decided).toMatchObject({ verdict: "team_better", decidedAt: 8 });
  });

  it("can keep going while one agent is ahead, for an owner who wants that answer", () => {
    expect(verdictOf(pairs(1, 4, 25), LONG_TWO_WAY)).toBeNull();
    expect(verdictOf(pairs(2, 4, 24), LONG_TWO_WAY)).toBe("team_not_ahead");
    expect(verdictOf(pairs(4, 3, 23), LONG_TWO_WAY)).toBeNull();
    const atFifty = (losses: number) => [...pairs(5, 5), ...pairs(0, losses - 5, 45 - losses)];
    expect(verdictOf(atFifty(8), LONG_TWO_WAY)).toBe("team_not_ahead");
    expect(verdictOf(atFifty(9), LONG_TWO_WAY)).toBeNull();
  });
});

describe("the fixed rule for 60 pairs or fewer", () => {
  it("needs 5, 8, 10, 11, 13, 15 and 16 wins at the end for 0 to 6 losses", () => {
    [5, 8, 10, 11, 13, 15, 16].forEach((wins, losses) => {
      const same = 60 - wins - losses;
      // The equal pairs last, so the halfway look sees the team ahead.
      const row = (w: number) => [...pairs(w, losses), ...pairs(0, 0, same + wins - w)];
      expect(verdictOf(row(wins), SHORT)).toBe("team_better");
      expect(verdictOf(row(wins - 1), SHORT)).toBe("not_settled");
    });
  });

  it("stops early at ten wins without a loss, not at nine", () => {
    expect(decidePairs(pairs(10, 0), SHORT)).toMatchObject({ verdict: "team_better" });
    expect(verdictOf(pairs(9, 0), SHORT)).toBeNull();
  });

  it("stops halfway when the team is not ahead, and that is final", () => {
    const halfway = pairs(4, 4, 22);
    expect(verdictOf(halfway, SHORT)).toBe("team_not_ahead");
    expect(decidePairs([...halfway, ...pairs(20, 0)], SHORT)).toMatchObject({
      verdict: "team_not_ahead",
      decidedAt: 30,
    });
  });
});

describe("the error rate, computed over every possible course of the experiment", () => {
  const DIFFERING = [0.05, 0.1, 0.15, 0.25, 0.35, 0.5];

  it("finds a false winner at most 4.26% of the time however long the open-ended rule goes on", () => {
    const falseWinners = (maxPairs: number, differing: number) => {
      const rule: StopRule = { kind: "open_ended", maxPairs, giveUp: "never" };
      const odds = verdictOdds(rule, { gain: 0, differing });
      return odds.team_better + odds.one_agent_better;
    };
    for (const differing of DIFFERING) expect(falseWinners(80, differing)).toBeLessThan(0.0426);
    // Every pair differs: the most chances there can be for a false winner.
    const limit = 2 * ((1 + Math.sqrt(5)) / 2) ** -8;
    expect(limit).toBeCloseTo(0.0426, 4);
    expect(falseWinners(250, 1)).toBeLessThan(limit);
    expect(falseWinners(250, 1)).toBeCloseTo(limit, 4);
  });

  it("finds a false winner at most 4.3% of the time with the fixed rule", () => {
    for (const maxPairs of [24, 40, 60]) {
      for (const differing of DIFFERING) {
        const odds = verdictOdds(
          { kind: "fixed", maxPairs, giveUp: "not_ahead" },
          { gain: 0, differing },
        );
        expect(odds.team_better + odds.one_agent_better).toBeLessThanOrEqual(0.043);
      }
    }
  });

  it("adds up to one", () => {
    for (const rule of [LONG, LONG_TWO_WAY, SHORT]) {
      const odds = verdictOdds(rule, { gain: 0.1, differing: 0.3 });
      const sum = odds.team_better + odds.one_agent_better + odds.team_not_ahead + odds.not_settled;
      expect(sum).toBeCloseTo(1, 10);
    }
  });
});

describe("what the rules can find when a quarter of the pairs differ", () => {
  const at = (rule: StopRule, gain: number) => verdictOdds(rule, { gain, differing: 0.25 });

  it("finds a gain of 20 points in 60 pairs nine times in ten with the fixed rule", () => {
    expect(at(SHORT, 0.2).team_better).toBeCloseTo(0.9, 2);
    expect(at({ ...SHORT, maxPairs: 40 }, 0.2).team_better).toBeCloseTo(0.7, 2);
    expect(at({ ...SHORT, maxPairs: 24 }, 0.2).team_better).toBeCloseTo(0.41, 1);
  });

  it("finds a gain of 20 points with the open-ended rule and usually misses 10 points", () => {
    expect(at(LONG, 0.2).team_better).toBeGreaterThan(0.86);
    expect(at(LONG, 0.1).team_better).toBeGreaterThan(0.25);
    expect(at(LONG, 0.1).team_better).toBeLessThan(0.4);
  });

  it("uses about 44 of 80 pairs for a gain of 20 points or none", () => {
    expect(at(LONG, 0.2).meanPairs).toBeGreaterThan(40);
    expect(at(LONG, 0.2).meanPairs).toBeLessThan(48);
    expect(at(LONG, 0).meanPairs).toBeGreaterThan(40);
    expect(at(LONG, 0).meanPairs).toBeLessThan(48);
  });

  it("rarely says that one agent is better unless the owner asks for that answer", () => {
    expect(at(LONG, -0.2).one_agent_better).toBeCloseTo(0.24, 2);
    expect(at(LONG_TWO_WAY, -0.2).one_agent_better).toBeCloseTo(0.88, 2);
  });
});

describe("the interval of the gain", () => {
  it("lies around (w - l) / (n + 2)", () => {
    const { low, high } = gainInterval(countPairs(pairs(12, 4, 44)));
    expect((low + high) / 2).toBeCloseTo(8 / 62, 10);
    const half = (2.12 * Math.sqrt(17 - 64 / 62)) / 62;
    expect(high - low).toBeCloseTo(2 * half, 10);
  });

  it("never leaves the range from -100% to +100%", () => {
    const { low, high } = gainInterval(countPairs(pairs(2, 0)));
    expect(high).toBeLessThanOrEqual(1);
    expect(low).toBeGreaterThanOrEqual(-1);
    expect(gainInterval(countPairs([]))).toEqual({ low: -1, high: 1 });
  });
});
