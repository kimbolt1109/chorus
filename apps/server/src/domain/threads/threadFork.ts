import { ThreadSchema, type Run, type Thread } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import { listAllRunsAscending } from "./threadRecovery.js";

export interface ForkDetails {
  id: string;
  title: string | undefined;
  scratchDir: string | null;
  now: string;
}

/** The thread a fork starts as. It knows its parent's turns up to the last one that has started. */
export function forkOf(
  store: Pick<Store, "listRuns">,
  parent: Thread,
  { id, title, scratchDir, now }: ForkDetails,
): Thread {
  const started = listAllRunsAscending(store, parent.id).filter((run) => run.startedAt !== null);
  return ThreadSchema.parse({
    id,
    projectId: parent.projectId,
    title: title ?? (parent.title === "" ? "Fork" : `${parent.title} (fork)`),
    scratch: parent.scratch,
    scratchDir,
    profileId: parent.profileId,
    model: parent.model,
    mode: parent.mode,
    light: parent.light,
    status: "idle",
    worktree: parent.worktree === null ? null : { ...parent.worktree },
    nativeSessionId: null,
    parent: {
      threadId: parent.id,
      kind: "fork",
      throughOrdinal: started.at(-1)?.ordinal ?? 0,
    },
    team: null,
    // The fork works in the same files, and the session it branches was not told either.
    pendingNote: parent.pendingNote,
    archived: false,
    pinned: false,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: now,
    updatedAt: now,
  });
}

/** The parent session a fork's first turn can branch from, when both use the same provider. */
export function forkableParentSession(
  store: Pick<Store, "getThread">,
  thread: Thread,
  run: Run,
): string | null {
  if (
    thread.scratch ||
    thread.nativeSessionId !== null ||
    thread.parent?.kind !== "fork" ||
    run.ordinal !== 1
  ) {
    return null;
  }
  const parent = store.getThread(thread.parent.threadId);
  if (parent === null || parent.scratch) return null;
  return parent.profileId === thread.profileId ? parent.nativeSessionId : null;
}
