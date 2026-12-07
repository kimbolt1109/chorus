import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { computeNextRunAt, isDue, nextDaily } from "./scheduleClock.js";

const MINUTE = 60_000;

/** A local wall-clock moment, so the daily tests do not depend on the machine's time zone. */
function local(year: number, month: number, day: number, hours: number, minutes: number): Date {
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}

describe("computeNextRunAt for an interval", () => {
  it("adds the interval minutes to the reference time", () => {
    const from = new Date("2026-12-06T12:00:00.000Z");
    expect(computeNextRunAt({ kind: "interval", everyMinutes: 15 }, from)).toBe(
      new Date(from.getTime() + 15 * MINUTE).toISOString(),
    );
    expect(computeNextRunAt({ kind: "interval", everyMinutes: 1_440 }, from)).toBe(
      "2026-12-07T12:00:00.000Z",
    );
  });

  it("is strictly after the reference time for a zero-minute interval", () => {
    const from = new Date("2026-12-06T12:00:00.000Z");
    expect(Date.parse(computeNextRunAt({ kind: "interval", everyMinutes: 0 }, from))).toBe(
      from.getTime(),
    );
    expect(
      Date.parse(computeNextRunAt({ kind: "interval", everyMinutes: 1 }, from)),
    ).toBeGreaterThan(from.getTime());
  });
});

describe("computeNextRunAt for a daily time", () => {
  it("returns today when the target time is still ahead", () => {
    const from = local(2026, 12, 6, 9, 30);
    const next = computeNextRunAt({ kind: "daily", time: "17:45" }, from);
    expect(next).toBe(local(2026, 12, 6, 17, 45).toISOString());
    expect(new Date(next).getTime()).toBeGreaterThan(from.getTime());
  });

  it("rolls over to tomorrow when the target time already passed", () => {
    const from = local(2026, 12, 6, 18, 0);
    expect(computeNextRunAt({ kind: "daily", time: "17:45" }, from)).toBe(
      local(2026, 12, 7, 17, 45).toISOString(),
    );
  });

  it("rolls over at the exact target time, keeping the wall clock across a month end", () => {
    const from = local(2026, 12, 31, 8, 0);
    expect(nextDaily("08:00", from)).toEqual(local(2027, 1, 1, 8, 0));
    expect(nextDaily("08:01", from)).toEqual(local(2026, 12, 31, 8, 1));
  });

  it("rejects a time that is not a local HH:MM", () => {
    const from = local(2026, 12, 6, 12, 0);
    expect(() => computeNextRunAt({ kind: "daily", time: "24:00" }, from)).toThrow(ValidationError);
    expect(() => computeNextRunAt({ kind: "daily", time: "7:5" }, from)).toThrow(ValidationError);
    expect(() => computeNextRunAt({ kind: "daily", time: "17:60" }, from)).toThrow(ValidationError);
    expect(() => computeNextRunAt({ kind: "daily", time: "noon" }, from)).toThrow(ValidationError);
  });
});

describe("isDue", () => {
  const now = new Date("2026-12-06T12:00:00.000Z");

  it("is true at or before the scheduled time and false ahead of it", () => {
    expect(isDue("2026-12-06T12:00:00.000Z", now)).toBe(true);
    expect(isDue("2026-12-06T11:59:59.999Z", now)).toBe(true);
    expect(isDue("2026-12-06T12:00:00.001Z", now)).toBe(false);
  });

  it("is false when nothing is scheduled or the timestamp is unreadable", () => {
    expect(isDue(null, now)).toBe(false);
    expect(isDue("not a time", now)).toBe(false);
  });
});
