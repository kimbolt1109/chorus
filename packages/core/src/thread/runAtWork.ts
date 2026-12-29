import type { Run } from "./threadModel.js";

/** The run that is under way, which a Stop is meant for. Undefined while none is, also when queued. */
export function runAtWork(runs: readonly Run[]): Run | undefined {
  return runs.findLast(({ status }) => status === "running" || status === "waiting");
}
