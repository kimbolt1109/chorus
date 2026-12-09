import type { ProviderEntry, QuotaWindow, Timer, TimerTarget, TimerTargetKind } from "@chorus/core";

import {
  COUNTDOWN_LIMIT_MS,
  dayOffset,
  dayWord,
  delayWord,
  formatClock,
  formatCountdown,
  formatDayTime,
  parseTime,
} from "./timeWords";

/** Settled timers shown under History. */
export const HISTORY_LIMIT = 20;

const TERMINAL_KINDS: readonly TimerTargetKind[] = ["chorus_terminal", "orca_terminal", "console"];

// ---------------------------------------------------------------------------------------------
// Grouping and the row facts
// ---------------------------------------------------------------------------------------------

export interface TimerGroups {
  upcoming: Timer[];
  needsLook: Timer[];
  history: Timer[];
}

/** When a timer last changed: its delivery, else its fire time, else its creation. */
export function settledAt(timer: Timer): number {
  return parseTime(timer.deliveredAt) ?? parseTime(timer.fireAt) ?? parseTime(timer.createdAt) ?? 0;
}

export function fireTime(timer: Timer): number | null {
  return parseTime(timer.fireAt);
}

/** Scheduled timers soonest first; failed and partly sent ones need a look; the rest is history. */
export function groupTimers(timers: readonly Timer[]): TimerGroups {
  const upcoming = timers
    .filter((timer) => timer.state === "scheduled")
    .sort((a, b) => {
      const left = fireTime(a) ?? Number.POSITIVE_INFINITY;
      const right = fireTime(b) ?? Number.POSITIVE_INFINITY;
      return left - right || (parseTime(a.createdAt) ?? 0) - (parseTime(b.createdAt) ?? 0);
    });
  const newestFirst = (a: Timer, b: Timer) => settledAt(b) - settledAt(a);
  const needsLook = timers
    .filter((timer) => timer.state === "partial" || timer.state === "failed")
    .sort(newestFirst);
  const history = timers
    .filter((timer) => timer.state === "sent" || timer.state === "cancelled")
    .sort(newestFirst)
    .slice(0, HISTORY_LIMIT);
  return { upcoming, needsLook, history };
}

/** The soonest scheduled timer that has a fire time. */
export function nextScheduled(timers: readonly Timer[]): Timer | null {
  return (
    timers
      .filter((timer) => timer.state === "scheduled" && fireTime(timer) !== null)
      .sort((a, b) => (fireTime(a) ?? 0) - (fireTime(b) ?? 0))[0] ?? null
  );
}

/** The big time on a row: a countdown when it is near, otherwise the clock time. */
export function timerWhen(timer: Timer, now: number): string {
  if (timer.state !== "scheduled") {
    const at = settledAt(timer);
    return dayOffset(at, now) === 0 ? formatClock(at) : formatDayTime(at, now);
  }
  const fireAt = fireTime(timer);
  if (fireAt === null) return "Waiting";
  const remaining = fireAt - now;
  if (remaining <= 0) return "Due now";
  if (remaining < COUNTDOWN_LIMIT_MS) return formatCountdown(remaining);
  return dayOffset(fireAt, now) >= 2 ? formatDayTime(fireAt, now) : formatClock(fireAt);
}

/** How far through its wait a scheduled timer is, 0 to 1. */
export function ringProgress(timer: Timer, now: number): number {
  const fireAt = fireTime(timer);
  const createdAt = parseTime(timer.createdAt);
  if (timer.state !== "scheduled" || fireAt === null || createdAt === null) return 0;
  if (fireAt <= createdAt) return 1;
  return Math.min(1, Math.max(0, (now - createdAt) / (fireAt - createdAt)));
}

export type RingTone = "scheduled" | "ok" | "warn" | "bad" | "off";

export function ringTone(timer: Timer): RingTone {
  switch (timer.state) {
    case "scheduled":
      return "scheduled";
    case "sent":
      return "ok";
    case "partial":
      return "warn";
    case "failed":
      return "bad";
    case "cancelled":
      return "off";
  }
}

export const STATE_LABELS: Record<Timer["state"], string> = {
  scheduled: "Scheduled",
  sent: "Sent",
  partial: "Partly sent",
  cancelled: "Cancelled",
  failed: "Failed",
};

// ---------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------

export const TARGET_KIND_ORDER: readonly TimerTargetKind[] = [
  "thread",
  "team",
  "chorus_terminal",
  "orca_terminal",
  "console",
];

export const TARGET_KIND_LABELS: Record<TimerTargetKind, string> = {
  thread: "Threads",
  team: "Team runs",
  chorus_terminal: "Uriel terminals",
  orca_terminal: "Orca terminals",
  console: "Other consoles",
};

export function threadTargetHandle(threadId: string): string {
  return `thread:${threadId}`;
}

export function threadIdOfHandle(handle: string): string | null {
  return handle.startsWith("thread:") ? handle.slice("thread:".length) : null;
}

export function groupTargets(
  targets: readonly TimerTarget[],
): { kind: TimerTargetKind; label: string; targets: TimerTarget[] }[] {
  return TARGET_KIND_ORDER.flatMap((kind) => {
    const inKind = targets.filter((target) => target.kind === kind);
    return inKind.length === 0 ? [] : [{ kind, label: TARGET_KIND_LABELS[kind], targets: inKind }];
  });
}

/** A target that can be brought to the front of the screen (the server only does outside ones). */
export function canFocusTarget(target: TimerTarget | undefined): boolean {
  return (
    target !== undefined &&
    target.connected &&
    (target.kind === "orca_terminal" || target.kind === "console")
  );
}

function fallbackLabel(handle: string): string {
  const colon = handle.indexOf(":");
  if (colon <= 0 || colon >= handle.length - 1) return handle;
  const id = handle.slice(colon + 1);
  // Another Windows console is known by its shell's process number once it has closed.
  return handle.slice(0, colon) === "universal" ? `console ${id}` : id;
}

/** What a result row or a sentence calls a target: "Terminal 1 in uriel", "feat/export in Orca". */
export function targetLabel(target: TimerTarget | undefined, handle: string): string {
  if (target === undefined) return fallbackLabel(handle);
  if (TERMINAL_KINDS.includes(target.kind) && target.project !== null && target.project !== "") {
    return `${target.title} in ${target.project}`;
  }
  return target.title;
}

function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length <= 3) return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
  return `${items.slice(0, 2).join(", ")} and ${items.length - 2} more`;
}

export interface Recipients {
  /** "Fix rounding in ledger export", "2 terminals". */
  short: string;
  /** The short form plus the names when there are several. */
  full: string;
}

export function describeRecipients(
  handles: readonly string[],
  targets: readonly TimerTarget[],
): Recipients {
  const byHandle = new Map(targets.map((target) => [target.handle, target]));
  const found = handles.map((handle) => byHandle.get(handle));
  const names = handles.map((handle, index) => targetLabel(found[index], handle));
  if (handles.length === 1) {
    const only = found[0];
    const name = only?.kind === "team" ? `the team chat of ${names[0] ?? ""}` : (names[0] ?? "");
    return { short: name, full: name };
  }
  const kinds = new Set(found.map((target) => target?.kind));
  const noun =
    kinds.size === 1 && kinds.has("thread")
      ? "threads"
      : kinds.size === 1 && kinds.has("team")
        ? "team chats"
        : [...kinds].every((kind) => kind !== undefined && TERMINAL_KINDS.includes(kind))
          ? "terminals"
          : "targets";
  const short = `${handles.length} ${noun}`;
  return { short, full: `${short}: ${listWords(names)}` };
}

// ---------------------------------------------------------------------------------------------
// Limits (the "limit resets" trigger)
// ---------------------------------------------------------------------------------------------

export interface LimitChoice {
  profileId: string;
  label: string;
  windowLabel: string | null;
  /** When the busiest window resets; null when unknown or already past. */
  resetAt: number | null;
}

function busiestWindow(entry: ProviderEntry): QuotaWindow | undefined {
  let busiest: QuotaWindow | undefined;
  for (const window of entry.quota?.windows ?? []) {
    if (busiest === undefined) {
      busiest = window;
    } else if (window.usedPercent !== busiest.usedPercent) {
      if (window.usedPercent > busiest.usedPercent) busiest = window;
    } else if (resetOf(window) < resetOf(busiest)) {
      busiest = window;
    }
  }
  return busiest;
}

function resetOf(window: QuotaWindow): number {
  return parseTime(window.resetsAt) ?? Number.POSITIVE_INFINITY;
}

/** Enabled provider profiles with the reset time the server will wait for (its busiest window). */
export function limitChoices(providers: readonly ProviderEntry[], now: number): LimitChoice[] {
  return providers
    .filter((entry) => entry.profile.enabled)
    .map((entry) => {
      const window = busiestWindow(entry);
      const reset = window === undefined ? null : parseTime(window.resetsAt);
      return {
        profileId: entry.profile.id,
        label: entry.profile.label,
        windowLabel: window?.label ?? null,
        resetAt: reset !== null && reset > now ? reset : null,
      };
    });
}

export function limitTitle(choice: LimitChoice): string {
  return choice.windowLabel === null ? choice.label : `${choice.label}, ${choice.windowLabel}`;
}

/** "Resets at 14:20, in 1h 48m", "Resets Thursday at 09:00". */
export function limitSub(choice: LimitChoice, now: number): string {
  if (choice.resetAt === null) return "No reset time reported yet";
  const day = dayWord(choice.resetAt, now, "long");
  if (day === null) {
    return `Resets at ${formatClock(choice.resetAt)}, ${formatCountdown(choice.resetAt - now)}`;
  }
  return `Resets ${day === "Tomorrow" ? "tomorrow" : day} at ${formatClock(choice.resetAt)}`;
}

// ---------------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------------

/** The line under a scheduled timer's message. */
export function describeTimer(
  timer: Timer,
  targets: readonly TimerTarget[],
  providers: readonly ProviderEntry[],
  now: number,
): string {
  const recipients = describeRecipients(timer.targets, targets).full;
  const fireAt = fireTime(timer);
  const day = fireAt === null ? null : dayWord(fireAt, now, "long");
  const lead = day === null ? `To ${recipients}` : `${day}, to ${recipients}`;
  const clock = fireAt === null ? null : formatClock(fireAt);
  switch (timer.trigger.type) {
    case "at":
      return lead;
    case "in":
      return `${lead}, after a ${delayWord(timer.trigger.delayMs)} delay${clock === null ? "" : `, at ${clock}`}`;
    case "limit_reset": {
      const profileId = timer.trigger.profileId;
      const label = providers.find((entry) => entry.profile.id === profileId)?.profile.label;
      const limit = label === undefined ? "the limit" : `${label}'s limit`;
      return clock === null
        ? `${lead}, when ${limit} resets (time not known yet)`
        : `${lead}, when ${limit} resets at ${clock}`;
    }
  }
}

/** The line under a settled timer in History. */
export function describeOutcome(timer: Timer, targets: readonly TimerTarget[]): string {
  const recipients = describeRecipients(timer.targets, targets).short;
  return timer.state === "cancelled"
    ? `Cancelled before it was due, for ${recipients}`
    : `Sent to ${recipients}`;
}

export interface DeliveryRow {
  handle: string;
  label: string;
  status: "sent" | "failed";
  /** The delivery time for a sent target, the reason for a failed one. */
  note: string;
  canFocus: boolean;
}

/** One row per target of a partly sent or failed timer. */
export function deliveryRows(timer: Timer, targets: readonly TimerTarget[]): DeliveryRow[] {
  const byHandle = new Map(targets.map((target) => [target.handle, target]));
  const delivered = parseTime(timer.deliveredAt);
  return timer.targets.map((handle) => {
    const target = byHandle.get(handle);
    const delivery = timer.deliveries.find((entry) => entry.handle === handle);
    const sent = delivery?.status === "sent";
    return {
      handle,
      label: targetLabel(target, handle),
      status: sent ? "sent" : "failed",
      note: sent
        ? delivered === null
          ? "Sent"
          : formatClock(delivered)
        : (delivery?.error ?? timer.error ?? "Not delivered"),
      canFocus: canFocusTarget(target),
    };
  });
}

/** The message cut to a short, one-line form for a button name or a preview. */
export function shortMessage(message: string, length = 40): string {
  const oneLine = message.replace(/\s+/g, " ").trim();
  return oneLine.length <= length ? oneLine : `${oneLine.slice(0, length - 1)}…`;
}
