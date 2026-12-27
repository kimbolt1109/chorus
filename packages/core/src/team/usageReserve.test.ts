import { describe, expect, it } from "vitest";

import { createRandom } from "./seededRandom.fixtures.js";
import { reserveRoom } from "./usageReserve.js";
import { NOW } from "./team.fixtures.js";

const HOUR = 3_600_000;
const WEEK = 168;
const weekly = (usedPercent: number, hours: number) => ({
  usedPercent,
  resetsAt: new Date(NOW + hours * HOUR).toISOString(),
  minutes: 10_080,
});
const fiveHours = (usedPercent: number, hours: number) => ({
  ...weekly(usedPercent, hours),
  minutes: 300,
});
const isOpen = (window: ReturnType<typeof weekly>, sessions = 0) =>
  reserveRoom(window, sessions, NOW)?.state === "open";

describe("the line under which a new task may start", () => {
  it("lets a week be used further the closer its reset is", () => {
    expect(isOpen(weekly(62.9, WEEK))).toBe(true);
    expect(isOpen(weekly(63, WEEK))).toBe(false);
    expect(isOpen(weekly(80, WEEK / 2))).toBe(true);
    expect(isOpen(weekly(81, WEEK / 2))).toBe(false);
    expect(isOpen(weekly(91, 0.1))).toBe(true);
    expect(isOpen(weekly(89, 144))).toBe(false);
    expect(isOpen(weekly(98, 0.1))).toBe(false);
  });

  it("does the same for five hours, and keeps back what the running sessions may still use", () => {
    expect(isOpen(fiveHours(74, 5))).toBe(true);
    expect(isOpen(fiveHours(75, 5))).toBe(false);
    expect(isOpen(fiveHours(84, 2.5), 0)).toBe(true);
    expect(isOpen(fiveHours(84, 2.5), 1)).toBe(false);
    expect(isOpen(weekly(79.5, WEEK / 2), 1)).toBe(true);
    expect(isOpen(weekly(79.9, WEEK / 2), 1)).toBe(false);
  });

  it("never closes a window that is not used", () => {
    for (const hours of [0.01, 5, WEEK, 2 * WEEK]) {
      for (const sessions of [0, 5, 40, 200]) {
        expect(isOpen(weekly(0, hours), sessions)).toBe(true);
        expect(isOpen(fiveHours(0, hours), sessions)).toBe(true);
      }
    }
  });

  it("opens again at the moment it names, and not before", () => {
    const random = createRandom(7);
    let closed = 0;
    for (let round = 0; round < 500; round += 1) {
      const length = random.pick([5, WEEK]);
      const hours = (random.int(1, 1_000) / 1_000) * length;
      const window = { ...weekly(random.int(1, 100), hours), minutes: length * 60 };
      const room = reserveRoom(window, 0, NOW);
      if (room?.state !== "closed") continue;
      closed += 1;
      const opensAt = room.opensAt!;
      expect(opensAt).toBeGreaterThanOrEqual(NOW);
      expect(opensAt).toBeLessThanOrEqual(Date.parse(window.resetsAt));
      expect(reserveRoom(window, 0, opensAt - 2 * 60_000)?.state).toBe("closed");
      if (window.usedPercent < (length === 5 ? 95 : 98)) {
        expect(reserveRoom(window, 0, opensAt + 60_000)?.state).toBe("open");
      } else {
        expect(opensAt).toBe(Date.parse(window.resetsAt));
      }
    }
    expect(closed).toBeGreaterThan(50);
  });

  it("does not hold for a window without a reset time, or of another or an unknown length", () => {
    expect(reserveRoom({ ...weekly(99, 1), resetsAt: null }, 0, NOW)).toBeNull();
    expect(reserveRoom({ ...weekly(99, 1), minutes: undefined }, 0, NOW)).toBeNull();
    expect(reserveRoom({ ...weekly(99, 1), minutes: 43_200 }, 0, NOW)).toBeNull();
  });
});
