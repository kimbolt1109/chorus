import type { Run, Thread } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import { undoneRuns } from "./fileRestore.js";
import { listAllRunsAscending } from "./threadRecovery.js";

/** Stops a chain of forks that is damaged or absurdly long. */
const FORK_DEPTH_LIMIT = 20;

/** The turns a session has to be told about when it did not take part in them, oldest first. */
export interface PastConversation {
  /** Turns of the threads this one was forked from, up to where each fork was made. */
  inherited: Run[];
  own: Run[];
  /** The inherited turns worked in a folder this thread does not use. */
  inheritedElsewhere: boolean;
  /** IDs of turns whose file changes were undone since. */
  undone: Set<string>;
  /** A thread this one was forked from no longer exists, so its turns are missing here. */
  parentMissing: boolean;
}

export function pastConversation(
  store: Pick<Store, "getThread" | "listRuns">,
  thread: Thread,
  currentRunId: string,
): PastConversation {
  const inherited: Run[] = [];
  const seen = new Set([thread.id]);
  const undone = new Set<string>();
  let child = thread;
  let parentMissing = false;
  let inheritedElsewhere = false;
  while (child.parent?.kind === "fork" && seen.size <= FORK_DEPTH_LIMIT) {
    const parent = store.getThread(child.parent.threadId);
    if (parent === null || seen.has(parent.id)) {
      parentMissing = parent === null;
      break;
    }
    seen.add(parent.id);
    const runs = begunRuns(store, parent.id);
    for (const id of undoneRuns(parent, runs)) undone.add(id);
    const known = runs.filter(knownAtFork(child));
    if (known.length > 0) {
      inherited.unshift(...known);
      // A chat without a project has a folder of its own, which a fork does not share.
      if (thread.scratch || parent.projectId !== thread.projectId) inheritedElsewhere = true;
    }
    child = parent;
  }
  const own = begunRuns(store, thread.id).filter(({ id }) => id !== currentRunId);
  for (const id of undoneRuns(thread, own)) undone.add(id);
  return { inherited, own, inheritedElsewhere, undone, parentMissing };
}

/**
 * The turns of a thread that have begun, in that order. Their numbers give the order in which they
 * were sent, and a message that interrupts runs before the ones that already wait in the queue.
 */
function begunRuns(store: Pick<Store, "listRuns">, threadId: string): Run[] {
  return listAllRunsAscending(store, threadId)
    .filter(
      ({ status, startedAt }) =>
        status === "completed" || (startedAt !== null && status !== "queued"),
    )
    .sort((a, b) => beganAt(a) - beganAt(b));
}

function beganAt({ startedAt, queuedAt }: Run): number {
  return Date.parse(startedAt ?? queuedAt);
}

function knownAtFork({ parent, createdAt }: Thread): (run: Run) => boolean {
  const through = parent?.throughOrdinal ?? Infinity;
  const forkedAt = Date.parse(createdAt);
  return (run) => run.ordinal <= through && beganAt(run) <= forkedAt;
}
