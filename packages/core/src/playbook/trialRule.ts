import { hashText } from "../seededOrder.js";
import type { TrialResult } from "./playbookModel.js";

/** No decision before this many results on each side: fewer than this is a coin toss. */
export const TRIAL_MIN_PER_SIDE = 6;
/** With this many results on each side the trial ends, whatever they say. */
export const TRIAL_MAX_PER_SIDE = 30;
/**
 * How sure the comparison must be that tasks with the lesson pass more often. The results are looked
 * at after every task, and looking often finds false winners, so a trial that still runs asks for
 * more than one that ends. Together the two keep a useless lesson less than 9% of the time.
 * `trialRule.test.ts` computes it exactly.
 */
export const TRIAL_KEEP_AT = 0.985;
/** The same at the last result, when there is no later look to be fooled by. */
export const TRIAL_KEEP_AT_END = 0.95;
/** At or below this the lesson is unlikely to help, and its place is worth more to the next one. */
export const TRIAL_DROP_AT = 0.3;
/** At or below this it probably makes things worse. It is dropped either way; this is the wording. */
const DID_WORSE_AT = 0.1;

export interface TrialSide {
  readonly passed: number;
  readonly total: number;
}

export interface TrialTally {
  readonly used: TrialSide;
  readonly heldBack: TrialSide;
}

export type TrialVerdict = "running" | "keep" | "drop";

export interface TrialJudgement {
  readonly verdict: TrialVerdict;
  /** How likely it is that tasks with the lesson pass more often, from 0 to 1. */
  readonly confidence: number;
  readonly reason: string;
}

export function tallyTrial(results: readonly TrialResult[]): TrialTally {
  const side = (used: boolean): TrialSide => {
    const own = results.filter((result) => result.used === used);
    return { passed: own.filter((result) => result.passed).length, total: own.length };
  };
  return { used: side(true), heldBack: side(false) };
}

/**
 * The probability that `used` has the higher pass rate, starting from no opinion about either side
 * (two Beta(1, 1) priors). Exact: a finite sum, no sampling.
 */
export function probabilityBetter(used: TrialSide, heldBack: TrialSide): number {
  const a = heldBack.passed + 1;
  const b = heldBack.total - heldBack.passed + 1;
  const c = used.passed + 1;
  const d = used.total - used.passed + 1;
  let sum = 0;
  for (let i = 0; i < c; i += 1) {
    sum += Math.exp(logBeta(a + i, b + d) - Math.log(d + i) - logBeta(1 + i, d) - logBeta(a, b));
  }
  return Math.min(1, Math.max(0, sum));
}

export function judgeTrial(tally: TrialTally): TrialJudgement {
  const { used, heldBack } = tally;
  const confidence = probabilityBetter(used, heldBack);
  const sides = `${describeSide(used)} with it, ${describeSide(heldBack)} without`;
  const fewest = Math.min(used.total, heldBack.total);
  if (fewest < TRIAL_MIN_PER_SIDE) {
    return { verdict: "running", confidence, reason: `Too early to tell: ${sides}` };
  }
  const atTheEnd = fewest >= TRIAL_MAX_PER_SIDE;
  if (confidence >= (atTheEnd ? TRIAL_KEEP_AT_END : TRIAL_KEEP_AT)) {
    return { verdict: "keep", confidence, reason: `Passed review first time more often: ${sides}` };
  }
  if (confidence <= TRIAL_DROP_AT) {
    const why = confidence <= DID_WORSE_AT ? "Did worse" : "Unlikely to help";
    return { verdict: "drop", confidence, reason: `${why}: ${sides}` };
  }
  if (atTheEnd) {
    return { verdict: "drop", confidence, reason: `No clear difference: ${sides}` };
  }
  return { verdict: "running", confidence, reason: `No clear winner yet: ${sides}` };
}

/**
 * Which side the next result belongs to. Results are paired, and a hash decides which one of each pair
 * gets the lesson, so both sides stay the same size and neither the engine nor an agent can choose.
 */
export function assignSide(lessonId: string, assigned: number): boolean {
  const pair = Math.floor(assigned / 2);
  const first = hashText(`${lessonId}:${pair}`) % 2 === 0;
  return assigned % 2 === 0 ? first : !first;
}

/**
 * Which side one attempt of a best-of-N task goes to. The attempts of a task alternate, so the judge
 * compares the same task with and without the lesson; a hash decides which attempt starts.
 */
export function assignAttemptSide(lessonId: string, taskKey: string, attempt: number): boolean {
  return (hashText(`${lessonId}:${taskKey}`) + attempt) % 2 === 0;
}

function describeSide(side: TrialSide): string {
  return `${side.passed} of ${side.total}`;
}

function logBeta(a: number, b: number): number {
  return logFactorial(a - 1) + logFactorial(b - 1) - logFactorial(a + b - 1);
}

/** `logFactorials[n]` is log(n!). Filled once, summed in the same order as a plain loop. */
const logFactorials: number[] = [0, 0];

function logFactorial(n: number): number {
  for (let i = logFactorials.length; i <= n; i += 1) {
    logFactorials.push((logFactorials[i - 1] ?? 0) + Math.log(i));
  }
  return logFactorials[Math.max(0, n)] ?? 0;
}
