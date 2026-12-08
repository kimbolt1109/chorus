import { AppError, type ProviderEntry, type Timer } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aProviderEntry } from "@tests/support/entities.js";

import type { TimedMessage } from "./timerModel.js";
import {
  SEND_NOW_TRIGGER,
  limitResetAt,
  orderTimers,
  resolveClockTrigger,
  toIso,
  toTimedMessage,
  toTimer,
} from "./timerRecords.js";

const NOW = new Date(2026, 11, 9, 10, 0, 0, 0).getTime();

function aTimer(overrides: Partial<Timer> = {}): Timer {
  return {
    id: "timer-1",
    message: "continue",
    targets: ["thread:t-1"],
    trigger: { type: "in", delayMs: 60_000 },
    state: "scheduled",
    fireAt: toIso(NOW + 60_000),
    createdAt: toIso(NOW),
    deliveredAt: null,
    deliveries: [],
    error: null,
    ...overrides,
  };
}

function entryWithWindows(
  windows: Array<{ id: string; usedPercent: number; resetsAt: string | null }>,
): ProviderEntry {
  return {
    ...aProviderEntry("claude-main"),
    quota: {
      profileId: "claude-main",
      readAt: toIso(NOW),
      source: "cli-call",
      windows: windows.map((window) => ({ ...window, label: window.id, pool: null })),
    },
  };
}

describe("resolveClockTrigger", () => {
  it("counts a delay from now", () => {
    expect(resolveClockTrigger({ type: "in", delayMs: 25 * 60_000 }, NOW)).toBe(NOW + 25 * 60_000);
  });

  it("takes a 24-hour clock time later today", () => {
    expect(resolveClockTrigger({ type: "at", time: "11:30" }, NOW)).toBe(
      new Date(2026, 11, 9, 11, 30, 0, 0).getTime(),
    );
  });

  it("takes a clock time that already passed as tomorrow", () => {
    expect(resolveClockTrigger({ type: "at", time: "09:15" }, NOW)).toBe(
      new Date(2026, 11, 10, 9, 15, 0, 0).getTime(),
    );
  });

  it("takes the current minute as tomorrow, as the engine does", () => {
    expect(resolveClockTrigger({ type: "at", time: "10:00" }, NOW)).toBe(
      new Date(2026, 11, 10, 10, 0, 0, 0).getTime(),
    );
  });
});

describe("limitResetAt", () => {
  const soon = toIso(NOW + 3_600_000);
  const later = toIso(NOW + 86_400_000);

  it("follows the window with the highest use", () => {
    const entry = entryWithWindows([
      { id: "five-hour", usedPercent: 92, resetsAt: soon },
      { id: "weekly", usedPercent: 40, resetsAt: later },
    ]);

    expect(limitResetAt(entry, NOW)).toBe(NOW + 3_600_000);
  });

  it("lets the window that resets first win a tie", () => {
    const entry = entryWithWindows([
      { id: "weekly", usedPercent: 50, resetsAt: later },
      { id: "five-hour", usedPercent: 50, resetsAt: soon },
    ]);

    expect(limitResetAt(entry, NOW)).toBe(NOW + 3_600_000);
  });

  it("is unknown when the provider reports no quota", () => {
    expect(limitResetAt(aProviderEntry("claude-main"), NOW)).toBeNull();
    expect(limitResetAt(null, NOW)).toBeNull();
  });

  it("is unknown when the busiest window does not say when it resets", () => {
    const entry = entryWithWindows([
      { id: "five-hour", usedPercent: 20, resetsAt: soon },
      { id: "weekly", usedPercent: 95, resetsAt: null },
    ]);

    expect(limitResetAt(entry, NOW)).toBeNull();
  });

  it("is unknown when the reset time already passed, which means a stale reading", () => {
    const entry = entryWithWindows([
      { id: "five-hour", usedPercent: 92, resetsAt: toIso(NOW - 1_000) },
    ]);

    expect(limitResetAt(entry, NOW)).toBeNull();
  });
});

describe("toTimedMessage", () => {
  it("builds the engine's scheduled record from a stored timer", () => {
    const timed = toTimedMessage(aTimer({ message: "go", targets: ["a", "b"] }));

    expect(timed).toMatchObject({
      id: "timer-1",
      message: "go",
      terminalHandles: ["a", "b"],
      status: "scheduled",
      targetTimestamp: NOW + 60_000,
      createdAt: NOW,
      totalDurationMs: 60_000,
      isTomorrow: false,
      targetTime: "10:01 AM",
    });
  });

  it("marks a fire time on a later day as tomorrow", () => {
    const timed = toTimedMessage(aTimer({ fireAt: toIso(NOW + 24 * 3_600_000) }));

    expect(timed.isTomorrow).toBe(true);
  });

  it("refuses a timer that has no fire time", () => {
    expect(() => toTimedMessage(aTimer({ fireAt: null }))).toThrow(AppError);
  });
});

describe("toTimer", () => {
  function finished(overrides: Partial<TimedMessage> = {}): TimedMessage {
    return {
      id: "timer-1",
      targetTime: "10:01 AM",
      targetTimestamp: NOW + 60_000,
      message: "continue",
      terminalHandles: ["thread:t-1", "universal:7"],
      status: "partial",
      createdAt: NOW,
      isTomorrow: false,
      totalDurationMs: 60_000,
      deliveries: [
        { terminalHandle: "thread:t-1", status: "sent" },
        { terminalHandle: "universal:7", status: "failed", error: "gone" },
      ],
      deliveredAt: NOW + 60_050,
      error: "universal:7: gone",
      ...overrides,
    };
  }

  it("keeps the stored trigger, fire time and creation time", () => {
    const prior = aTimer({
      trigger: { type: "limit_reset", profileId: "claude-main" },
      createdAt: toIso(NOW - 5_000),
    });

    expect(toTimer(finished(), prior)).toEqual({
      id: "timer-1",
      message: "continue",
      targets: ["thread:t-1", "universal:7"],
      trigger: { type: "limit_reset", profileId: "claude-main" },
      state: "partial",
      fireAt: prior.fireAt,
      createdAt: toIso(NOW - 5_000),
      deliveredAt: toIso(NOW + 60_050),
      deliveries: [
        { handle: "thread:t-1", status: "sent", error: null },
        { handle: "universal:7", status: "failed", error: "gone" },
      ],
      error: "universal:7: gone",
    });
  });

  it("stores a record with no stored timer under the send-now trigger", () => {
    const timer = toTimer(finished({ status: "failed", deliveredAt: undefined }), null);

    expect(timer.trigger).toEqual(SEND_NOW_TRIGGER);
    expect(timer.fireAt).toBe(toIso(NOW + 60_000));
    expect(timer.createdAt).toBe(toIso(NOW));
    expect(timer.deliveredAt).toBeNull();
  });

  it("round-trips a scheduled timer", () => {
    const timer = aTimer();

    expect(toTimer(toTimedMessage(timer), timer)).toEqual(timer);
  });
});

describe("orderTimers", () => {
  it("lists scheduled timers soonest first, those without a fire time last, then history newest first", () => {
    const soon = aTimer({ id: "soon", fireAt: toIso(NOW + 1_000) });
    const later = aTimer({ id: "later", fireAt: toIso(NOW + 9_000) });
    const unknown = aTimer({
      id: "unknown",
      trigger: { type: "limit_reset", profileId: "claude-main" },
      fireAt: null,
    });
    const olderSent = aTimer({
      id: "older-sent",
      state: "sent",
      createdAt: toIso(NOW - 9_000),
      deliveredAt: toIso(NOW - 8_000),
    });
    const newerCancelled = aTimer({
      id: "newer-cancelled",
      state: "cancelled",
      createdAt: toIso(NOW - 2_000),
    });
    const failed = aTimer({
      id: "failed",
      state: "failed",
      createdAt: toIso(NOW - 4_000),
    });

    const ordered = orderTimers([olderSent, unknown, failed, later, newerCancelled, soon]);

    expect(ordered.map((timer) => timer.id)).toEqual([
      "soon",
      "later",
      "unknown",
      "newer-cancelled",
      "failed",
      "older-sent",
    ]);
  });
});
