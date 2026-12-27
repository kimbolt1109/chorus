import { hashText } from "../seededOrder.js";
import type { ExperimentSide } from "./experimentPlan.js";

const HASH_VALUES = 2 ** 32;

/** Whether a side solves a pair in a dry run: true with chance `rate`, the same for the same seed. */
export function drySolves(
  seed: string,
  pairIndex: number,
  side: ExperimentSide,
  rate: number,
): boolean {
  return hashText(`${seed}:${pairIndex}:${side}`) / HASH_VALUES < rate;
}
