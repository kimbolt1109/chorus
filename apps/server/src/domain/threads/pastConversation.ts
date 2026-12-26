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
  beforeOrdinal: number,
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
    const runs = listAllRunsAscending(store, parent.id);
    for (const id of undoneRuns(parent, runs)) undone.add(id);
    const known = runs.filter(knownAtFork(child));
    if (known.length > 0) {
      inherited.unshift(...known);
      // A chat without a project has a folder of its own, which a fork does not share.
      if (thread.scratch || parent.projectId !== thread.projectId) inheritedElsewhere = true;
    }
    child = parent;
  }
  const runs = listAllRunsAscending(store, thread.id).filter((run) => run.ordinal < beforeOrdinal);
  for (const id of undoneRuns(thread, runs)) undone.add(id);
  return { inherited, own: runs.filter(hasRun), inheritedElsewhere, undone, parentMissing };
}

function hasRun({ status, startedAt }: Run): boolean {
  return status === "completed" || (startedAt !== null && status !== "queued");
}

function knownAtFork({ parent, createdAt }: Thread): (run: Run) => boolean {
  const through = parent?.throughOrdinal;
  if (through !== undefined) return (run) => hasRun(run) && run.ordinal <= through;
  const forkedAt = Date.parse(createdAt);
  return (run) => hasRun(run) && Date.parse(run.startedAt ?? run.queuedAt) <= forkedAt;
}
