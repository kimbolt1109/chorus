import type { AttemptRecord } from "./experimentRun.js";

export type MoveAfterError =
  { readonly kind: "go_on" } | { readonly kind: "wait" | "stop"; readonly error: string };

function outsideErrorOf({ team, one }: AttemptRecord): {
  readonly error: string;
  readonly quotaSpent: boolean;
} | null {
  for (const side of [team, one]) {
    if (side !== null && side.outsideError !== null) {
      return { error: side.outsideError, quotaSpent: side.quotaSpent };
    }
  }
  return null;
}

/**
 * What to do after the last attempt. One outside error may pass by itself, so the next try waits a
 * while. A used-up quota or an error that comes back will not: going on would turn a long outage
 * into unsolved tasks, and those into a verdict.
 */
export function moveAfterError(attempts: readonly AttemptRecord[]): MoveAfterError {
  const errors = attempts.filter(({ status }) => status !== "stopped").map(outsideErrorOf);
  const last = errors.at(-1) ?? null;
  if (last === null) return { kind: "go_on" };
  const hasComeBack = (errors.at(-2) ?? null) !== null;
  return { kind: last.quotaSpent || hasComeBack ? "stop" : "wait", error: last.error };
}
