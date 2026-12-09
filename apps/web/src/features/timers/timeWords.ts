const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The contract's ceiling for a delay. */
export const MAX_DELAY_MS = 7 * DAY;
/** A timer further away than this shows its clock time instead of a countdown. */
export const COUNTDOWN_LIMIT_MS = 12 * HOUR;

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function parseTime(iso: string | null): number | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

// ---------------------------------------------------------------------------------------------
// Time words
// ---------------------------------------------------------------------------------------------

/** 24-hour local clock, "03:00". */
export function formatClock(at: number): string {
  const date = new Date(at);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function startOfDay(at: number): number {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Calendar days from `now` to `at`: 0 today, 1 tomorrow, -1 yesterday. */
export function dayOffset(at: number, now: number): number {
  return Math.round((startOfDay(at) - startOfDay(now)) / DAY);
}

/** "Tomorrow", "Mon", "Dec 21", or null for today. */
export function dayWord(at: number, now: number, style: "short" | "long" = "short"): string | null {
  const offset = dayOffset(at, now);
  if (offset === 0) return null;
  if (offset === 1) return "Tomorrow";
  if (offset === -1) return "Yesterday";
  const date = new Date(at);
  if (Math.abs(offset) < 7) {
    return date.toLocaleDateString("en", { weekday: style === "long" ? "long" : "short" });
  }
  return date.toLocaleDateString("en", { month: "short", day: "numeric" });
}

/** "Today 03:00", "Yesterday 19:20", "Mon 14:05". */
export function formatDayTime(at: number, now: number): string {
  return `${dayWord(at, now) ?? "Today"} ${formatClock(at)}`;
}

/** "in 1h 48m", "in 25m", "in 40s", or "now". Minutes round up so the count never runs early. */
export function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return "now";
  const seconds = Math.ceil(remainingMs / SECOND);
  if (seconds < 60) return `in ${seconds}s`;
  const totalMinutes = Math.ceil(seconds / 60);
  if (totalMinutes < 60) return `in ${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `in ${hours}h` : `in ${hours}h ${minutes}m`;
}

export function delayWord(delayMs: number): string {
  if (delayMs % DAY === 0) return `${delayMs / DAY}-day`;
  if (delayMs % HOUR === 0) return `${delayMs / HOUR}-hour`;
  if (delayMs < MINUTE) return `${Math.round(delayMs / SECOND)}-second`;
  return `${Math.round(delayMs / MINUTE)}-minute`;
}
