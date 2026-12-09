import type { ProviderEntry, ShellSnapshot, Timer, TimerTarget } from "@chorus/core";

import { HOUR, MINUTE } from "./timeWords";
import { describeRecipients, timerWhen } from "./timersModel";

/** Something that waits on the owner, read from the shell snapshot. */
export interface NeedsYouItem {
  id: string;
  /** What is asked, for example "A plan is ready". */
  ask: string;
  /** Where it comes from. */
  why: string;
  /** The button label. */
  action: string;
  /** The in-app path the button opens. */
  href: string;
}

/** Threads that are running or starting. */
export function workingCount(shell: ShellSnapshot | null): number {
  return (
    shell?.threads.filter(
      (thread) => !thread.archived && (thread.status === "running" || thread.status === "starting"),
    ).length ?? 0
  );
}

/** Threads waiting on an approval or a question, and team runs waiting on a plan or a result. */
export function needsYouItems(shell: ShellSnapshot | null): NeedsYouItem[] {
  if (shell === null) return [];
  const project = (id: string | null) =>
    id === null ? null : (shell.projects.find((entry) => entry.id === id)?.name ?? null);
  const threads = shell.threads
    .filter((thread) => !thread.archived && thread.status === "waiting")
    .map((thread) => ({
      at: thread.updatedAt,
      item: {
        id: `thread:${thread.id}`,
        ask: thread.title === "" ? "A thread is waiting for you" : thread.title,
        why: ["Waiting for your answer", project(thread.projectId)]
          .filter((part) => part !== null)
          .join(" · "),
        action: "Open",
        href: `/t/${encodeURIComponent(thread.id)}`,
      },
    }));
  const runs = shell.teamRuns
    .filter(
      (run) => run.status === "awaiting_plan_approval" || run.status === "awaiting_final_approval",
    )
    .map((run) => ({
      at: run.updatedAt,
      item: {
        id: `team:${run.id}`,
        ask: run.status === "awaiting_plan_approval" ? "A plan is ready" : "A result is ready",
        why: run.goal,
        action: run.status === "awaiting_plan_approval" ? "Review plan" : "Review result",
        href: `/team/${encodeURIComponent(run.id)}`,
      },
    }));
  return [...threads, ...runs].sort((a, b) => b.at.localeCompare(a.at)).map(({ item }) => item);
}

/** "3 working · 2 need you"; zero parts are left out. */
export function orbSummary(working: number, needs: number): string {
  const parts = [
    working > 0 ? `${working} working` : null,
    needs > 0 ? `${needs} need you` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "All quiet" : parts.join(" · ");
}

/** The orb's accessible name: the next timer and what needs the owner. */
export function orbLabel(next: Timer | null, now: number, needs: number): string {
  const parts = ["Uriel."];
  if (next === null) {
    parts.push("Nothing scheduled.");
  } else {
    const when = timerWhen(next, now);
    parts.push(
      when === "Due now"
        ? "A timer is due now."
        : when.startsWith("in ")
          ? `Next timer ${when}.`
          : `Next timer at ${when}.`,
    );
  }
  if (needs > 0) parts.push(needs === 1 ? "1 thing needs you." : `${needs} things need you.`);
  return parts.join(" ");
}

/** The short line under an upcoming timer in the panel: `"continue" to Fix rounding, when Claude resets`. */
export function describeOrbTimer(
  timer: Timer,
  targets: readonly TimerTarget[],
  providers: readonly ProviderEntry[],
): string {
  const to = describeRecipients(timer.targets, targets).short;
  const base = `"${timer.message}" to ${to}`;
  if (timer.trigger.type !== "limit_reset") return base;
  const profileId = timer.trigger.profileId;
  const label = providers.find((entry) => entry.profile.id === profileId)?.profile.label;
  return `${base}, when ${label ?? "the limit"} resets`;
}

/** The delays the quick timer offers. */
export const QUICK_DELAYS: readonly { label: string; ms: number }[] = [
  { label: "in 5m", ms: 5 * MINUTE },
  { label: "in 15m", ms: 15 * MINUTE },
  { label: "in 25m", ms: 25 * MINUTE },
  { label: "in 1h", ms: HOUR },
  { label: "in 3h", ms: 3 * HOUR },
];

export const DEFAULT_QUICK_DELAY_MS = 25 * MINUTE;

/** The target a quick timer starts on: the current console, else the first thread, else the first. */
export function defaultQuickTarget(targets: readonly TimerTarget[]): string | null {
  const usable = targets.filter((target) => target.connected);
  return (
    (
      usable.find((target) => target.isCurrent) ??
      usable.find((target) => target.kind === "thread") ??
      usable[0]
    )?.handle ?? null
  );
}
