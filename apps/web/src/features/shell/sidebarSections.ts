import type { Thread } from "@chorus/core";

/** Statuses that keep a thread in the Working section. */
const WORKING_STATUSES: ReadonlySet<Thread["status"]> = new Set(["running", "starting", "waiting"]);

export function isActiveThread(thread: Thread): boolean {
  return !thread.archived && thread.lifecycle === "active";
}

export function isWorkingThread(thread: Thread): boolean {
  return WORKING_STATUSES.has(thread.status);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Mirrors the shell order: pinned first, then custom order, then `updatedAt` descending. */
function compareSortOrder(a: number, b: number): number {
  if (a > 0 && b > 0) return a - b;
  if (a > 0) return -1;
  if (b > 0) return 1;
  return 0;
}

export function orderThreads(threads: readonly Thread[]): Thread[] {
  return [...threads].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      compareSortOrder(a.sortOrder, b.sortOrder) ||
      compareText(b.updatedAt, a.updatedAt) ||
      compareText(a.id, b.id),
  );
}

export interface SidebarSections {
  /** Running, starting, or waiting threads, across projects and scratch. */
  working: Thread[];
  pinned: Thread[];
  scratch: Thread[];
  projects: Map<string, Thread[]>;
  snoozed: Thread[];
  settled: Thread[];
}

export interface SidebarSectionOptions {
  /** Group running/waiting threads under Working at the top of the sidebar. Defaults to true. */
  workingSection?: boolean;
  /** Hide pinned and working sections so the sidebar lists only projects (and scratch). */
  boringSidebar?: boolean;
}

/**
 * Partitions every non-archived active thread into exactly one section, so no title is
 * rendered twice. Snoozed and settled threads only appear in their own section.
 */
export function sectionThreads(
  threads: readonly Thread[],
  options: SidebarSectionOptions = {},
): SidebarSections {
  const boring = options.boringSidebar === true;
  const showWorking = !boring && options.workingSection !== false;
  const ordered = orderThreads(threads);
  const active = ordered.filter(isActiveThread);
  const pinned = boring ? [] : active.filter((thread) => thread.pinned);
  const unpinned = boring ? active : active.filter((thread) => !thread.pinned);
  const working = showWorking ? unpinned.filter(isWorkingThread) : [];
  const rest = showWorking ? unpinned.filter((thread) => !isWorkingThread(thread)) : unpinned;
  const scratch = rest.filter((thread) => thread.scratch || thread.projectId === null);
  const projects = new Map<string, Thread[]>();
  for (const thread of rest) {
    if (thread.scratch || thread.projectId === null) continue;
    const list = projects.get(thread.projectId) ?? [];
    list.push(thread);
    projects.set(thread.projectId, list);
  }
  return {
    working,
    pinned,
    scratch,
    projects,
    snoozed: ordered.filter((thread) => !thread.archived && thread.lifecycle === "snoozed"),
    settled: ordered.filter((thread) => !thread.archived && thread.lifecycle === "settled"),
  };
}

/** Moves `draggedId` to `targetId`'s slot: before when dragging upward, after when dragging downward. */
export function reorderIds(ids: readonly string[], draggedId: string, targetId: string): string[] {
  const fromIndex = ids.indexOf(draggedId);
  const toIndex = ids.indexOf(targetId);
  if (draggedId === targetId || fromIndex === -1 || toIndex === -1) return [...ids];
  const remaining = ids.filter((id) => id !== draggedId);
  const targetIndex = remaining.indexOf(targetId);
  const insertAt = fromIndex < toIndex ? targetIndex + 1 : targetIndex;
  return [...remaining.slice(0, insertAt), draggedId, ...remaining.slice(insertAt)];
}
