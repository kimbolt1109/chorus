import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";
import { formatRemainingTime, parseClockTimeString, resolveTargetTimestamp } from "./clockTime.js";

describe("parseClockTimeString", () => {
  it("parses 12-hour formatted strings with AM/PM", () => {
    expect(parseClockTimeString("3:30 PM")).toEqual({
      hours: 3,
      minutes: 30,
      ampm: "PM",
    });
    expect(parseClockTimeString("09:15 am")).toEqual({
      hours: 9,
      minutes: 15,
      ampm: "AM",
    });
    expect(parseClockTimeString("12:00 PM")).toEqual({
      hours: 12,
      minutes: 0,
      ampm: "PM",
    });
    expect(parseClockTimeString("12:00 AM")).toEqual({
      hours: 12,
      minutes: 0,
      ampm: "AM",
    });
  });

  it("parses 24-hour formatted strings into 12-hour equivalent", () => {
    expect(parseClockTimeString("15:30")).toEqual({
      hours: 3,
      minutes: 30,
      ampm: "PM",
    });
    expect(parseClockTimeString("00:15")).toEqual({
      hours: 12,
      minutes: 15,
      ampm: "AM",
    });
    expect(parseClockTimeString("12:00")).toEqual({
      hours: 12,
      minutes: 0,
      ampm: "PM",
    });
  });

  it("throws ValidationError on invalid string formats", () => {
    expect(() => parseClockTimeString("invalid")).toThrow(ValidationError);
    expect(() => parseClockTimeString("13:00 PM")).toThrow(ValidationError);
    expect(() => parseClockTimeString("3:65 PM")).toThrow(ValidationError);
  });
});

describe("resolveTargetTimestamp", () => {
  it("schedules for today if the target time is later today", () => {
    // 2026-10-19 10:00:00
    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const result = resolveTargetTimestamp({ hours: 3, minutes: 30, ampm: "PM" }, now);

    expect(result.isTomorrow).toBe(false);
    expect(result.formattedTime).toBe("03:30 PM");

    const expectedDate = new Date(2026, 9, 19, 15, 30, 0, 0);
    expect(result.targetTimestamp).toBe(expectedDate.getTime());
    expect(result.totalDurationMs).toBe(5.5 * 60 * 60 * 1000);
  });

  it("schedules for tomorrow if the target time has already passed today", () => {
    // 2026-10-19 16:00:00 (4:00 PM)
    const now = new Date(2026, 9, 19, 16, 0, 0, 0);
    const result = resolveTargetTimestamp({ hours: 3, minutes: 30, ampm: "PM" }, now);

    expect(result.isTomorrow).toBe(true);
    expect(result.formattedTime).toBe("03:30 PM");

    const expectedDate = new Date(2026, 9, 20, 15, 30, 0, 0);
    expect(result.targetTimestamp).toBe(expectedDate.getTime());
    expect(result.totalDurationMs).toBe(23.5 * 60 * 60 * 1000);
  });

  it("correctly handles midnight 12:00 AM", () => {
    // 2026-10-19 23:00:00
    const now = new Date(2026, 9, 19, 23, 0, 0, 0);
    const result = resolveTargetTimestamp({ hours: 12, minutes: 0, ampm: "AM" }, now);

    expect(result.isTomorrow).toBe(true);
    const expected = new Date(2026, 9, 20, 0, 0, 0, 0);
    expect(result.targetTimestamp).toBe(expected.getTime());
  });
});

describe("formatRemainingTime", () => {
  it("formats remaining milliseconds into HH:MM:SS", () => {
    expect(formatRemainingTime(0)).toBe("00:00:00");
    expect(formatRemainingTime(65 * 1000)).toBe("00:01:05");
    expect(formatRemainingTime((3600 + 120 + 45) * 1000)).toBe("01:02:45");
  });
});
