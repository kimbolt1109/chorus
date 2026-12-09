import type { ShellSnapshot, TeamRun, Thread } from "@chorus/core";

import { isActiveThread } from "./sidebarSections";

/** One thing that waits on the owner: an approval or answer, a plan to review, a result to merge. */
export type NeedsYouItem =
  | { kind: "thread"; thread: Thread }
  | { kind: "plan"; run: TeamRun }
  | { kind: "merge"; run: TeamRun };

function newestFirst(a: { updatedAt: string }, b: { updatedAt: string }): number {
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
}

/**
 * Everything the shell snapshot says is waiting on the owner. Threads come first, then plans, then
 * results. The server will build this list once for every client (spec section 14); until then
 * the snapshot is the source.
 */
export function needsYouItems(shell: ShellSnapshot | null): NeedsYouItem[] {
  if (shell === null) return [];
  const threads = shell.threads
    .filter((thread) => isActiveThread(thread) && thread.status === "waiting")
    .sort(newestFirst);
  const plans = shell.teamRuns.filter((run) => run.status === "awaiting_plan_approval");
  const merges = shell.teamRuns.filter((run) => run.status === "awaiting_final_approval");
  return [
    ...threads.map((thread): NeedsYouItem => ({ kind: "thread", thread })),
    ...plans.sort(newestFirst).map((run): NeedsYouItem => ({ kind: "plan", run })),
    ...merges.sort(newestFirst).map((run): NeedsYouItem => ({ kind: "merge", run })),
  ];
}

export function needsYouCount(shell: ShellSnapshot | null): number {
  return needsYouItems(shell).length;
}
