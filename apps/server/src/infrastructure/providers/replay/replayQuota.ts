import type { UsageSnapshot } from "@chorus/core";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** Synthetic two-window quota: 12% of the 5-hour window and 30% of the weekly one are used. */
export function replayUsage(profileId: string, readAt: string): UsageSnapshot {
  const base = Date.parse(readAt);
  return {
    profileId,
    windows: [
      {
        id: "five_hour",
        label: "5-hour window",
        usedPercent: 12,
        resetsAt: new Date(base + FIVE_HOURS_MS).toISOString(),
        pool: null,
      },
      {
        id: "weekly",
        label: "Weekly",
        usedPercent: 30,
        resetsAt: new Date(base + SEVEN_DAYS_MS).toISOString(),
        pool: null,
      },
    ],
    readAt,
    source: "cli-call",
  };
}
