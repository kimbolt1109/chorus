/** Snooze presets and wake labels for the thread lifecycle. */

const HOUR_MS = 3_600_000;

export interface SnoozePreset {
  id: "hour" | "tomorrow" | "indefinite";
  label: string;
  /** ISO wake timestamp; `null` keeps the snooze indefinite. */
  until: string | null;
}

function pad(value: number): string {
  return value < 10 ? "0" + value : String(value);
}

/** The next 09:00 after `now`, in local time. */
export function nextMorning(now: number): Date {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return tomorrow;
}

export function snoozePresets(now: number): SnoozePreset[] {
  return [
    { id: "hour", label: "1 hour", until: new Date(now + HOUR_MS).toISOString() },
    { id: "tomorrow", label: "Until tomorrow 09:00", until: nextMorning(now).toISOString() },
    { id: "indefinite", label: "Indefinite", until: null },
  ];
}

/** `Until HH:MM` for a timed snooze, `Indefinite` when it never wakes by itself. */
export function wakeLabel(snoozedUntil: string | null): string {
  if (snoozedUntil === null) return "Indefinite";
  const at = new Date(snoozedUntil);
  if (Number.isNaN(at.getTime())) return "Indefinite";
  return "Until " + pad(at.getHours()) + ":" + pad(at.getMinutes());
}

/** The full local wake time, shown as a tooltip next to the short label. */
export function wakeTitle(snoozedUntil: string | null): string {
  if (snoozedUntil === null) return "Snoozed until you wake it";
  const at = new Date(snoozedUntil);
  if (Number.isNaN(at.getTime())) return "Snoozed until you wake it";
  return "Wakes " + at.toLocaleString();
}
