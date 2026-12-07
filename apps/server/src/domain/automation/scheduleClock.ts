import { ValidationError } from "@chorus/core";

/** A schedule that has a next run: a fixed interval or a daily local time. */
export type ClockSchedule =
  { kind: "interval"; everyMinutes: number } | { kind: "daily"; time: string };

const DAILY_TIME = /^(\d{2}):(\d{2})$/;

/**
 * When the schedule fires next, strictly after `from`. An interval adds its minutes to `from`.
 * A daily schedule returns the next local `HH:MM`: today when that is still ahead, tomorrow
 * otherwise, moving the calendar day rather than adding 24 hours so a daylight-saving change
 * keeps the wall-clock time.
 */
export function computeNextRunAt(schedule: ClockSchedule, from: Date): string {
  switch (schedule.kind) {
    case "interval":
      return new Date(from.getTime() + schedule.everyMinutes * 60_000).toISOString();
    case "daily":
      return nextDaily(schedule.time, from).toISOString();
  }
}

/** True when the timestamp is a real time that `now` has reached. */
export function isDue(nextRunAt: string | null, now: Date): boolean {
  if (nextRunAt === null) return false;
  const due = Date.parse(nextRunAt);
  return Number.isFinite(due) && due <= now.getTime();
}

/** The next local `HH:MM` strictly after `from`; `date` is a calendar day, not a duration. */
export function nextDaily(time: string, from: Date): Date {
  const { hours, minutes } = parseDailyTime(time);
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hours, minutes);
  if (today.getTime() > from.getTime()) return today;
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, hours, minutes);
}

function parseDailyTime(time: string): { hours: number; minutes: number } {
  const match = DAILY_TIME.exec(time);
  const hours = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  const minutes = match?.[2] === undefined ? Number.NaN : Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) {
    throw new ValidationError(`"${time}" is not a local HH:MM time`);
  }
  return { hours, minutes };
}
