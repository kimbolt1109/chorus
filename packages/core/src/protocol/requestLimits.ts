import type { RpcMethod } from "./rpc.js";

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

const DEFAULT_LIMIT_MS = 30 * SECOND_MS;

/**
 * Methods that wait for git and its hooks, for a remote or for gh. Each limit is above what the
 * server allows those steps, so it is the server that gives up first and says why. A connection
 * that closes ends the wait at once.
 */
const SLOW_LIMITS_MS: ReadonlyMap<string, number> = new Map<RpcMethod, number>([
  // Reads the changes, stages them and runs the hooks, each with a limit of its own.
  ["git.commit", 11 * MINUTE_MS],
  ["git.push", 4 * MINUTE_MS],
  ["git.openPullRequest", 3 * MINUTE_MS],
  ["git.listPullRequests", 2 * MINUTE_MS],
  ["git.getPullRequest", 4 * MINUTE_MS],
  ["git.commentPullRequest", 2 * MINUTE_MS],
  ["git.mergePullRequest", 4 * MINUTE_MS],
  ["threads.create", 3 * MINUTE_MS],
  ["threads.delete", 3 * MINUTE_MS],
  ["threads.revert", 3 * MINUTE_MS],
  ["threads.move", 3 * MINUTE_MS],
  ["threads.recoverWorktree", 3 * MINUTE_MS],
  ["teams.finish", 6 * MINUTE_MS],
  ["teams.cancel", 3 * MINUTE_MS],
  ["teams.assign", 3 * MINUTE_MS],
  ["teams.retryTask", 3 * MINUTE_MS],
  ["teams.skipTask", 3 * MINUTE_MS],
  ["teams.resume", 3 * MINUTE_MS],
]);

/** How long a client waits for the answer to a request before it stops waiting. */
export function requestLimitMs(method: string): number {
  return SLOW_LIMITS_MS.get(method) ?? DEFAULT_LIMIT_MS;
}

/** What follows when a request got no answer: nobody knows on this side whether it was done. */
export const MAY_STILL_WORK = "Uriel may still be working on this, so check before you try again.";

export function describeNoAnswer(limitMs: number): string {
  const time =
    limitMs < MINUTE_MS
      ? `${Math.round(limitMs / SECOND_MS)} seconds`
      : `${Math.round(limitMs / MINUTE_MS)} minutes`;
  return `No answer after ${time}. ${MAY_STILL_WORK}`;
}
