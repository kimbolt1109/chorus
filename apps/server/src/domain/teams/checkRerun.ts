import { outputLabel } from "@chorus/core";

import { checkOutputOf } from "./checkOutputs.js";
import type { CheckRunResult } from "./teamPorts.js";

const MINUTE = 60_000;

/**
 * A second run is worth its time while it is short beside what a false alarm costs: about 15 minutes
 * for a blamed task or a fixer, and less before a review, where reviewers may still see through it.
 */
export const RERUN_WITHIN_MS = { merge: 4 * MINUTE, review: 2 * MINUTE };

const QUOTED_CHARS = 1_000;

/** Whether a failure should be seen a second time before anyone acts on it. */
export function deservesSecondRun(result: CheckRunResult, withinMs: number): boolean {
  if (result.passed || result.timedOut === true) return false;
  return result.durationMs !== undefined && result.durationMs <= withinMs;
}

/** What the run is told when a failure did not come back: it may still be a real one. */
export function unsteadyCheckNotice(first: CheckRunResult, cwd: string): string {
  const quoted = checkOutputOf(first, QUOTED_CHARS, [cwd]);
  return `The check \`${first.command}\` failed once, then passed on the same files, so it counts as passed. Something in it depends on timing or luck. ${outputLabel(quoted)} of the first run:\n${quoted.tail}`;
}
