import { ValidationError } from "@chorus/core";

import type { AmPm, ClockTimeInput, ResolvedClockTime } from "./timerModel.js";

export function formatClockTime(date: Date): string {
  const h24 = date.getHours();
  const ampm: AmPm = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const hh = h12.toString().padStart(2, "0");
  const mm = date.getMinutes().toString().padStart(2, "0");
  return `${hh}:${mm} ${ampm}`;
}

export function parseClockTimeString(input: string): ClockTimeInput {
  const trimmed = input.trim();
  const match12 = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(trimmed);
  if (match12 !== null) {
    const rawHours = Number(match12[1]);
    const rawMinutes = Number(match12[2]);
    const rawAmPm = match12[3]?.toUpperCase() as AmPm;
    if (rawHours < 1 || rawHours > 12) {
      throw new ValidationError("hours must be between 1 and 12");
    }
    if (rawMinutes < 0 || rawMinutes > 59) {
      throw new ValidationError("minutes must be between 0 and 59");
    }
    return { hours: rawHours, minutes: rawMinutes, ampm: rawAmPm };
  }

  const match24 = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (match24 !== null) {
    const h24 = Number(match24[1]);
    const m = Number(match24[2]);
    if (h24 < 0 || h24 > 23 || m < 0 || m > 59) {
      throw new ValidationError("invalid 24-hour time format");
    }
    const ampm: AmPm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return { hours: h12, minutes: m, ampm };
  }

  throw new ValidationError("time must be in 'H:MM AM/PM' format (e.g. '3:30 PM')");
}

export function resolveTargetTimestamp(
  input: ClockTimeInput,
  now: Date = new Date(),
): ResolvedClockTime {
  const { hours, minutes, ampm } = input;
  if (!Number.isInteger(hours) || hours < 1 || hours > 12) {
    throw new ValidationError("hours must be an integer between 1 and 12");
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    throw new ValidationError("minutes must be an integer between 0 and 59");
  }
  if (ampm !== "AM" && ampm !== "PM") {
    throw new ValidationError("ampm must be either 'AM' or 'PM'");
  }

  let hour24: number;
  if (ampm === "AM") {
    hour24 = hours === 12 ? 0 : hours;
  } else {
    hour24 = hours === 12 ? 12 : hours + 12;
  }

  const target = new Date(now.getTime());
  target.setHours(hour24, minutes, 0, 0);

  let isTomorrow = false;
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
    isTomorrow = true;
  }

  const targetTimestamp = target.getTime();
  const totalDurationMs = Math.max(0, targetTimestamp - now.getTime());
  const formattedHours = hours.toString().padStart(2, "0");
  const formattedMinutes = minutes.toString().padStart(2, "0");
  const formattedTime = `${formattedHours}:${formattedMinutes} ${ampm}`;

  return {
    targetTimestamp,
    formattedTime,
    isTomorrow,
    totalDurationMs,
  };
}

export function formatRemainingTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const hh = hours.toString().padStart(2, "0");
  const mm = minutes.toString().padStart(2, "0");
  const ss = seconds.toString().padStart(2, "0");

  return `${hh}:${mm}:${ss}`;
}
