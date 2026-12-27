/** What the two sides did with the same task: did the hidden check pass on their work? */
export interface PairOutcome {
  readonly team: boolean;
  readonly one: boolean;
}

export interface PairCounts {
  readonly both: number;
  readonly onlyTeam: number;
  readonly onlyOne: number;
  readonly neither: number;
}

export type ExperimentVerdict =
  "team_better" | "one_agent_better" | "team_not_ahead" | "not_settled";

/**
 * How an experiment ends.
 *
 * `open_ended` may be looked at after every pair, stopped, and gone on with later. When neither side
 * is better, a win and a loss are equally likely, and the chance that the wins ever reach twice the
 * losses plus 8 is phi^-8 (phi the golden ratio): 2.13% for each side, 4.26% for both.
 *
 * `fixed` finds more in 60 pairs or fewer, but only as long as the number of pairs is never raised.
 * `pairedDecision.test.ts` computes the error rates of both.
 */
export interface StopRule {
  readonly kind: "open_ended" | "fixed";
  readonly maxPairs: number;
  /**
   * When to give up early. Giving up only saves quota: it never makes a winner. `not_ahead` stops
   * unless the team leads; `level` stops only while the sides are level, so that "one agent is
   * better" can be found too; `never` goes on to the last pair. The fixed rule always gives up
   * halfway when the team is not ahead.
   */
  readonly giveUp: "not_ahead" | "level" | "never";
}

export interface PairedDecision {
  /** Null while more pairs are needed. */
  readonly verdict: ExperimentVerdict | null;
  /** The pair that decided it; null without a verdict. */
  readonly decidedAt: number | null;
  readonly counts: PairCounts;
}

/** At this many pairs the open-ended rule gives up when the lead (wins - losses) is in the range. */
const GIVE_UP_AT: Record<StopRule["giveUp"], ReadonlyMap<number, readonly [number, number]>> = {
  not_ahead: new Map([
    [30, [-Infinity, 0]],
    [50, [-Infinity, 3]],
  ]),
  level: new Map([
    [30, [-2, 0]],
    [50, [-3, 3]],
  ]),
  never: new Map(),
};
const OPEN_ENDED_MARGIN = 8;
const FIXED_EARLY_MARGIN = 10;
/** Wide enough that the interval still covers the truth 92% of the time after an early stop. */
const INTERVAL_Z = 2.12;

function winnerByMargin(wins: number, losses: number, margin: number): ExperimentVerdict | null {
  if (wins >= 2 * losses + margin) return "team_better";
  if (losses >= 2 * wins + margin) return "one_agent_better";
  return null;
}

/** `wins`: pairs only the team solved. `losses`: pairs only the one agent solved. */
function verdictAt(
  wins: number,
  losses: number,
  pairs: number,
  rule: StopRule,
): ExperimentVerdict | null {
  if (rule.kind === "open_ended") {
    const winner = winnerByMargin(wins, losses, OPEN_ENDED_MARGIN);
    if (winner !== null) return winner;
    const [low, high] = GIVE_UP_AT[rule.giveUp].get(pairs) ?? [Infinity, -Infinity];
    if (wins - losses >= low && wins - losses <= high) return "team_not_ahead";
    return pairs >= rule.maxPairs ? "not_settled" : null;
  }
  const winner = winnerByMargin(wins, losses, FIXED_EARLY_MARGIN);
  if (winner !== null) return winner;
  if (pairs >= rule.maxPairs) {
    if (2 * (wins - losses) ** 2 <= 9 * (wins + losses)) return "not_settled";
    return wins > losses ? "team_better" : "one_agent_better";
  }
  return pairs === Math.floor(rule.maxPairs / 2) && wins <= losses ? "team_not_ahead" : null;
}

export function countPairs(outcomes: readonly PairOutcome[]): PairCounts {
  const count = (team: boolean, one: boolean): number =>
    outcomes.filter((outcome) => outcome.team === team && outcome.one === one).length;
  return {
    both: count(true, true),
    onlyTeam: count(true, false),
    onlyOne: count(false, true),
    neither: count(false, false),
  };
}

/** Reads finished pairs in the order of the plan and says whether they decide the experiment. */
export function decidePairs(outcomes: readonly PairOutcome[], rule: StopRule): PairedDecision {
  let wins = 0;
  let losses = 0;
  for (const [index, { team, one }] of outcomes.entries()) {
    if (team && !one) wins += 1;
    if (one && !team) losses += 1;
    const pairs = index + 1;
    const verdict = verdictAt(wins, losses, pairs, rule);
    if (verdict === null) continue;
    const isWinner = verdict === "team_better" || verdict === "one_agent_better";
    // Pairs after giving up mean that the owner went on, which the open-ended rule allows.
    const isFinal = isWinner || rule.kind === "fixed" || pairs === outcomes.length;
    if (isFinal) {
      return { verdict, decidedAt: pairs, counts: countPairs(outcomes.slice(0, pairs)) };
    }
  }
  return { verdict: null, decidedAt: null, counts: countPairs(outcomes) };
}

/**
 * The gain of the team in solved tasks, from -1 to 1. For display beside a verdict: the verdict never
 * comes from it, and after an early stop the gain it shows is usually too large.
 */
export function gainInterval(counts: PairCounts): { low: number; high: number } {
  const wins = counts.onlyTeam;
  const losses = counts.onlyOne;
  const size = wins + losses + counts.both + counts.neither + 2;
  const centre = (wins - losses) / size;
  const half = (INTERVAL_Z * Math.sqrt(wins + losses + 1 - (wins - losses) ** 2 / size)) / size;
  return { low: Math.max(-1, centre - half), high: Math.min(1, centre + half) };
}

export type VerdictOdds = Readonly<Record<ExperimentVerdict, number>> & {
  readonly meanPairs: number;
};

/**
 * How likely each verdict is when the truth is known: the team solves `gain` more of the tasks (0.2 is
 * 20 points), and the sides differ in `differing` of the pairs. Exact: every course is counted.
 */
export function verdictOdds(
  rule: StopRule,
  truth: { readonly gain: number; readonly differing: number },
): VerdictOdds {
  const win = Math.max(0, (truth.differing + truth.gain) / 2);
  const loss = Math.max(0, (truth.differing - truth.gain) / 2);
  const same = 1 - win - loss;
  const odds = { team_better: 0, one_agent_better: 0, team_not_ahead: 0, not_settled: 0 };
  let meanPairs = 0;
  /** `open[wins][losses]`: how likely it is to be there with nothing decided yet. */
  let open: number[][] = [[1]];
  for (let pairs = 1; pairs <= rule.maxPairs; pairs += 1) {
    const next: number[][] = [];
    for (let wins = 0; wins <= pairs; wins += 1) {
      const row: number[] = [];
      for (let losses = 0; losses <= pairs - wins; losses += 1) {
        const likelihood =
          (open[wins]?.[losses] ?? 0) * same +
          (open[wins - 1]?.[losses] ?? 0) * win +
          (open[wins]?.[losses - 1] ?? 0) * loss;
        const verdict = likelihood === 0 ? null : verdictAt(wins, losses, pairs, rule);
        if (verdict !== null) {
          odds[verdict] += likelihood;
          meanPairs += likelihood * pairs;
        }
        row.push(verdict === null ? likelihood : 0);
      }
      next.push(row);
    }
    open = next;
  }
  return { ...odds, meanPairs };
}
