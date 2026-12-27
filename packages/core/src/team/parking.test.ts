import { describe, expect, it } from "vitest";

import { isParked, isParkedLong, wakeTime } from "./parking.js";
import { CLAUDE, NOW } from "./team.fixtures.js";

const MINUTE = 60_000;

function until(minutes: number) {
  const at = new Date(NOW + minutes * MINUTE).toISOString();
  return { parked: { until: at, opensAt: at, profileId: CLAUDE, canStartAnyway: false } };
}

describe("wakeTime", () => {
  it("is a minute after the reset", () => {
    expect(wakeTime(NOW + 90 * MINUTE, NOW)).toBe(NOW + 91 * MINUTE);
  });

  it("is never sooner than in five minutes, so that a reset that is due is not asked for at once", () => {
    expect(wakeTime(NOW + MINUTE, NOW)).toBe(NOW + 5 * MINUTE);
    expect(wakeTime(NOW - 60 * MINUTE, NOW)).toBe(NOW + 5 * MINUTE);
  });
});

describe("isParked", () => {
  it("holds until the time has come", () => {
    expect(isParked(until(1), NOW)).toBe(true);
    expect(isParked(until(0), NOW)).toBe(false);
    expect(isParked({}, NOW)).toBe(false);
  });

  it("tells a wait of more than six hours apart", () => {
    expect(isParkedLong(until(7 * 60), NOW)).toBe(true);
    expect(isParkedLong(until(5 * 60), NOW)).toBe(false);
  });
});
