import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordingLogger } from "@tests/support/loggers.js";

import { MaintenanceService, type MaintenanceServiceDeps } from "./maintenanceService.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = "2026-12-31T12:00:00.000Z";
const THIRTY_DAYS_BEFORE = "2026-12-01T12:00:00.000Z";

function service(pruneEvents: (olderThan: string) => number) {
  const { logger, entries } = recordingLogger();
  const deps = {
    store: { pruneEvents },
    clock: () => NOW,
    logger,
  } as unknown as MaintenanceServiceDeps;
  return { maintenance: new MaintenanceService(deps), logs: entries };
}

describe("MaintenanceService event retention", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("deletes events older than thirty days", () => {
    const pruneEvents = vi.fn(() => 7);

    expect(service(pruneEvents).maintenance.pruneExpiredEvents()).toBe(7);
    expect(pruneEvents.mock.calls).toEqual([[THIRTY_DAYS_BEFORE]]);
  });

  it("prunes when its timers start and once a day until they stop", () => {
    const pruneEvents = vi.fn(() => 0);
    const { maintenance } = service(pruneEvents);

    maintenance.startTimers();
    expect(pruneEvents).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * DAY_MS);
    expect(pruneEvents).toHaveBeenCalledTimes(3);

    maintenance.stopTimers();
    vi.advanceTimersByTime(2 * DAY_MS);
    expect(pruneEvents).toHaveBeenCalledTimes(3);
  });

  it("keeps the daily prune going after one fails, and says why", () => {
    const pruneEvents = vi.fn(() => {
      throw new Error("database is locked");
    });
    const { maintenance, logs } = service(pruneEvents);

    maintenance.startTimers();
    vi.advanceTimersByTime(DAY_MS);

    expect(pruneEvents).toHaveBeenCalledTimes(2);
    expect(logs.filter((entry) => entry.level === "warn")).toHaveLength(2);
    maintenance.stopTimers();
  });
});

describe("MaintenanceService stopping a thread", () => {
  it("closes the session although its CLI refuses to stop what runs", async () => {
    const calls: string[] = [];
    const { logger, entries } = recordingLogger();
    const threads = {
      interrupt: async () => {
        calls.push("interrupt");
        throw new Error("A stopped command may still be running: npm run dev.");
      },
      closeThreadSession: async (threadId: string) => {
        calls.push(`close ${threadId}`);
      },
    };
    const maintenance = new MaintenanceService({
      threads,
      logger,
    } as unknown as MaintenanceServiceDeps);

    await expect(maintenance.stopChild({ kind: "thread", id: "t1" })).resolves.toEqual({
      ok: true,
    });
    expect(calls).toEqual(["interrupt", "close t1"]);
    expect(entries.map(({ level }) => level)).toEqual(["warn"]);
  });
});
