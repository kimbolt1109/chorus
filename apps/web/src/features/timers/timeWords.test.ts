import { describe, expect, it } from "vitest";

import {
  dayOffset,
  dayWord,
  delayWord,
  formatClock,
  formatCountdown,
  formatDayTime,
  HOUR,
  MINUTE,
} from "./timeWords";

const NOW = new Date(2026, 11, 9, 12, 32, 0).getTime();
const at = (day: number, hours: number, minutes: number) =>
  new Date(2026, 11, day, hours, minutes, 0).getTime();

describe("formatCountdown", () => {
  it("rounds minutes up so a countdown never runs early", () => {
    expect(formatCountdown(25 * MINUTE)).toBe("in 25m");
    expect(formatCountdown(24 * MINUTE + 1_000)).toBe("in 25m");
    expect(formatCountdown(HOUR + 48 * MINUTE)).toBe("in 1h 48m");
  });

  it("shows seconds in the last minute and hours alone on the hour", () => {
    expect(formatCountdown(40_000)).toBe("in 40s");
    expect(formatCountdown(2 * HOUR)).toBe("in 2h");
    expect(formatCountdown(HOUR - 30_000)).toBe("in 1h");
  });

  it("says now once nothing is left", () => {
    expect(formatCountdown(0)).toBe("now");
    expect(formatCountdown(-5_000)).toBe("now");
  });
});

describe("clock and day words", () => {
  it("writes the clock in 24 hours with a leading zero", () => {
    expect(formatClock(at(10, 3, 0))).toBe("03:00");
    expect(formatClock(at(9, 17, 45))).toBe("17:45");
  });

  it("names the calendar day relative to now", () => {
    expect(dayOffset(at(10, 3, 0), NOW)).toBe(1);
    expect(dayWord(at(9, 17, 0), NOW)).toBeNull();
    expect(dayWord(at(10, 3, 0), NOW)).toBe("Tomorrow");
    expect(dayWord(at(8, 19, 20), NOW)).toBe("Yesterday");
    expect(dayWord(at(7, 14, 5), NOW)).toBe("Mon");
    expect(dayWord(at(7, 14, 5), NOW, "long")).toBe("Monday");
    expect(dayWord(at(31, 9, 0), NOW)).toBe("Dec 31");
  });

  it("joins the day and the clock for history rows", () => {
    expect(formatDayTime(at(9, 3, 0), NOW)).toBe("Today 03:00");
    expect(formatDayTime(at(8, 19, 20), NOW)).toBe("Yesterday 19:20");
    expect(formatDayTime(at(7, 14, 5), NOW)).toBe("Mon 14:05");
  });
});

describe("delayWord", () => {
  it("picks the largest whole unit", () => {
    expect(delayWord(50 * MINUTE)).toBe("50-minute");
    expect(delayWord(2 * HOUR)).toBe("2-hour");
    expect(delayWord(48 * HOUR)).toBe("2-day");
    expect(delayWord(90 * MINUTE)).toBe("90-minute");
    expect(delayWord(30_000)).toBe("30-second");
  });
});
