import { describe, expect, it } from "vitest";

import { nextMorning, snoozePresets, wakeLabel, wakeTitle } from "./threadSnooze";

const NOON = new Date(2026, 11, 7, 12, 30, 0, 0).getTime();

describe("snooze presets", () => {
  it("offers an hour, tomorrow 09:00, and an indefinite snooze", () => {
    const presets = snoozePresets(NOON);
    expect(presets.map((preset) => preset.label)).toEqual([
      "1 hour",
      "Until tomorrow 09:00",
      "Indefinite",
    ]);
    expect(presets[0]?.until).toBe(new Date(NOON + 3_600_000).toISOString());
    expect(presets[2]?.until).toBeNull();
  });

  it("wakes tomorrow morning at 09:00 local time", () => {
    const morning = nextMorning(NOON);
    expect(morning.getHours()).toBe(9);
    expect(morning.getMinutes()).toBe(0);
    expect(morning.getDate()).toBe(new Date(NOON).getDate() + 1);
  });
});

describe("wake labels", () => {
  it("labels an indefinite snooze", () => {
    expect(wakeLabel(null)).toBe("Indefinite");
    expect(wakeTitle(null)).toBe("Snoozed until you wake it");
  });

  it("labels a timed snooze with its local hour and minute", () => {
    const until = new Date(2026, 11, 8, 9, 5, 0, 0).toISOString();
    expect(wakeLabel(until)).toBe("Until 09:05");
    expect(wakeTitle(until)).toContain("Wakes");
  });

  it("treats an unparseable timestamp as indefinite", () => {
    expect(wakeLabel("not-a-date")).toBe("Indefinite");
    expect(wakeTitle("not-a-date")).toBe("Snoozed until you wake it");
  });
});
