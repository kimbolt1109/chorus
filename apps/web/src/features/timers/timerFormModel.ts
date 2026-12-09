import type { ProviderEntry, TimerDraft, TimerTarget } from "@chorus/core";

import { dayOffset, dayWord, formatClock, HOUR, MAX_DELAY_MS, MINUTE, pad2 } from "./timeWords";
import { describeRecipients } from "./timersModel";

export type TriggerChoice = "at" | "in" | "reset";
export type DelayUnit = "minutes" | "hours";

export interface TimerFormValues {
  message: string;
  trigger: TriggerChoice;
  time: string;
  delay: string;
  unit: DelayUnit;
  profileId: string | null;
  targets: readonly string[];
}

/** Accepts "17:45", "9:05", "1745" and "945"; returns "HH:mm" or null. */
export function normalizeClock(text: string): string | null {
  const match = /^\s*(\d{1,2}):?(\d{2})\s*$/.exec(text);
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

/** The next time the clock shows `time`: today if still ahead, otherwise tomorrow (like the server). */
export function nextClockTime(time: string, now: number): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const today = new Date(now);
  today.setHours(hours, minutes, 0, 0);
  if (today.getTime() > now) return today.getTime();
  today.setDate(today.getDate() + 1);
  return today.getTime();
}

export function delayMsOf(delay: string, unit: DelayUnit): number | null {
  if (!/^\s*\d+\s*$/.test(delay)) return null;
  const amount = Number(delay);
  return amount > 0 ? amount * (unit === "hours" ? HOUR : MINUTE) : null;
}

/** A sensible first time for the form: half an hour ahead, on a five-minute mark. */
export function defaultClock(now: number): string {
  const ahead = now + 30 * MINUTE;
  const date = new Date(ahead);
  date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5, 0, 0);
  return formatClock(date.getTime());
}

export function defaultFormValues(now: number): TimerFormValues {
  return {
    message: "",
    trigger: "at",
    time: defaultClock(now),
    delay: "25",
    unit: "minutes",
    profileId: null,
    targets: [],
  };
}

export type DraftResult = { ok: true; draft: TimerDraft } | { ok: false; reason: string };

export function buildDraft(values: TimerFormValues): DraftResult {
  const message = values.message.trim();
  if (message === "") return { ok: false, reason: "Write the message to send." };
  if (message.length > 20_000) return { ok: false, reason: "The message is too long." };
  if (values.targets.length === 0) return { ok: false, reason: "Choose where to send it." };
  if (values.targets.length > 20) return { ok: false, reason: "Pick at most 20 targets." };
  if (values.trigger === "at") {
    const time = normalizeClock(values.time);
    if (time === null) return { ok: false, reason: "Use 24-hour time, like 17:45." };
    return {
      ok: true,
      draft: { message, targets: [...values.targets], trigger: { type: "at", time } },
    };
  }
  if (values.trigger === "in") {
    const delayMs = delayMsOf(values.delay, values.unit);
    if (delayMs === null) return { ok: false, reason: "Enter a whole number for the delay." };
    if (delayMs > MAX_DELAY_MS) return { ok: false, reason: "A delay can be up to 7 days." };
    return {
      ok: true,
      draft: { message, targets: [...values.targets], trigger: { type: "in", delayMs } },
    };
  }
  if (values.profileId === null) return { ok: false, reason: "Choose which limit to wait for." };
  return {
    ok: true,
    draft: {
      message,
      targets: [...values.targets],
      trigger: { type: "limit_reset", profileId: values.profileId },
    },
  };
}

/** When a clock-time or delay schedule sends: "today at 17:45", "tomorrow at 03:00", "at 12:57". */
export function whenPhrase(values: TimerFormValues, now: number): string | null {
  if (values.trigger === "at") {
    const time = normalizeClock(values.time);
    if (time === null) return null;
    const day = dayOffset(nextClockTime(time, now), now) === 0 ? "today" : "tomorrow";
    return `${day} at ${time}`;
  }
  if (values.trigger === "in") {
    const delayMs = delayMsOf(values.delay, values.unit);
    if (delayMs === null || delayMs > MAX_DELAY_MS) return null;
    const at = now + delayMs;
    const day = dayWord(at, now, "long");
    return `${day === null ? "" : `${day.toLowerCase()} `}at ${formatClock(at)}`;
  }
  return null;
}

/** The hint under the trigger's inputs, for example "Sends today at 17:45." */
export function triggerHint(values: TimerFormValues, now: number): string | null {
  if (values.trigger === "reset") return null;
  const phrase = whenPhrase(values, now);
  if (values.trigger === "at") {
    return phrase === null
      ? "Use 24-hour time, like 17:45."
      : `Sends ${phrase}. A time already past means tomorrow.`;
  }
  if (phrase !== null) return `Sends ${phrase}. A delay can be up to 7 days.`;
  return delayMsOf(values.delay, values.unit) === null
    ? "Enter a whole number."
    : "A delay can be up to 7 days.";
}

/** The sentence above the form's buttons, for example "Sends today at 17:45 to 2 terminals." */
export function scheduleSummary(
  values: TimerFormValues,
  targets: readonly TimerTarget[],
  providers: readonly ProviderEntry[],
  now: number,
): string {
  if (values.targets.length === 0) return "Choose where to send it.";
  const recipients = describeRecipients(values.targets, targets).short;
  if (values.trigger !== "reset") {
    const phrase = whenPhrase(values, now);
    return phrase === null ? `Sends to ${recipients}.` : `Sends ${phrase} to ${recipients}.`;
  }
  const label = providers.find((entry) => entry.profile.id === values.profileId)?.profile.label;
  return label === undefined
    ? `Sends to ${recipients} when a limit resets.`
    : `Sends when ${label}'s limit resets to ${recipients}.`;
}
