import type { ShellSnapshot, TeamRun, Thread } from "@chorus/core";

import { isActiveThread } from "@/features/shell/sidebarSections";

/** How many finished things Today lists. */
const FINISHED_LIMIT = 5;
/** Without a record of the last visit, "since you were last here" means the last day. */
export const DEFAULT_LOOKBACK_MS = 86_400_000;

export type FinishedItem =
  { kind: "thread"; thread: Thread; at: number } | { kind: "team"; run: TeamRun; at: number };

export interface WorkingNow {
  threads: Thread[];
  runs: TeamRun[];
}

function newestFirst(a: { updatedAt: string }, b: { updatedAt: string }): number {
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
}

/**
 * Agents at work. A thread that waits on the owner is under "Needs you", not here, so every
 * thread and run appears in exactly one section.
 */
export function workingNow(shell: ShellSnapshot | null): WorkingNow {
  if (shell === null) return { threads: [], runs: [] };
  return {
    threads: shell.threads
      .filter(
        (thread) =>
          isActiveThread(thread) && (thread.status === "running" || thread.status === "starting"),
      )
      .sort(newestFirst),
    runs: shell.teamRuns
      .filter(
        (run) =>
          run.status === "planning" || run.status === "running" || run.status === "integrating",
      )
      .sort(newestFirst),
  };
}

/**
 * Threads that ran and stopped, and runs that completed, after `since` (epoch milliseconds),
 * newest first. A thread that never ran is not "finished".
 */
export function finishedSince(shell: ShellSnapshot | null, since: number): FinishedItem[] {
  if (shell === null) return [];
  const threads = shell.threads
    .filter(
      (thread) =>
        isActiveThread(thread) &&
        thread.status === "idle" &&
        thread.lastRunId !== null &&
        Date.parse(thread.updatedAt) > since,
    )
    .map((thread): FinishedItem => ({ kind: "thread", thread, at: Date.parse(thread.updatedAt) }));
  const runs = shell.teamRuns
    .filter((run) => run.status === "completed" && Date.parse(run.updatedAt) > since)
    .map((run): FinishedItem => ({ kind: "team", run, at: Date.parse(run.updatedAt) }));
  return [...threads, ...runs].sort((a, b) => b.at - a.at).slice(0, FINISHED_LIMIT);
}

/** 412600000 reads as "412,600,000" (LEDGER: numbers use commas). */
export function groupDigits(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** The ring of a timer: how much of the wait is left, 0 to 1. */
export function timerRemaining(createdAt: string, fireAt: string, now: number): number {
  const total = Date.parse(fireAt) - Date.parse(createdAt);
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, Math.max(0, (Date.parse(fireAt) - now) / total));
}

/** "in 1h 48m", "in 12m", "in 45s": how long until a timer fires. */
export function timeUntil(fireAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(fireAt) - now) / 1_000));
  if (seconds < 60) return "in " + seconds + "s";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return "in " + minutes + "m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return "in " + hours + "h" + (rest > 0 ? " " + rest + "m" : "");
  const days = Math.floor(hours / 24);
  const spare = hours % 24;
  return "in " + days + "d" + (spare > 0 ? " " + spare + "h" : "");
}
