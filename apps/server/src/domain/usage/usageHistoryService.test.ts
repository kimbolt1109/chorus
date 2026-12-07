import { DEFAULT_PREFERENCES, type Preferences } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store, StoreWriter, UsageRecord } from "@/domain/persistence/store.js";
import { UsageHistoryService } from "@/domain/usage/usageHistoryService.js";

const NOW = "2026-12-08T12:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

function aUsageRecord(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: "run-1",
    recordedAt: "2026-12-08T10:00:00.000Z",
    profileId: "claude",
    providerKind: "claude",
    model: "haiku",
    threadId: "thread-1",
    runId: "run-1",
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    ...overrides,
  };
}

interface FakeStore {
  store: Store;
  pruneCutoffs: string[];
}

function fakeStore(records: UsageRecord[] = []): FakeStore {
  const pruneCutoffs: string[] = [];
  const writer = {
    pruneUsageRecords: (olderThanIso: string) => {
      pruneCutoffs.push(olderThanIso);
      return 0;
    },
  } as unknown as StoreWriter;
  const store = {
    listUsageRecords: (sinceIso: string) =>
      records.filter((record) => record.recordedAt >= sinceIso),
    transaction: <T>(fn: (tx: StoreWriter) => T): T => fn(writer),
  } as unknown as Store;
  return { store, pruneCutoffs };
}

function makeService(
  records: UsageRecord[] = [],
  preferences: Partial<Preferences> = {},
): { service: UsageHistoryService; pruneCutoffs: string[]; warnings: string[] } {
  const { store, pruneCutoffs } = fakeStore(records);
  const warnings: string[] = [];
  const service = new UsageHistoryService({
    store,
    preferences: () => ({ ...DEFAULT_PREFERENCES, ...preferences }),
    clock: () => NOW,
    logger: {
      debug: () => undefined,
      info: () => undefined,
      warn: (message) => {
        warnings.push(message);
      },
      error: () => undefined,
    },
  });
  return { service, pruneCutoffs, warnings };
}

describe("UsageHistoryService.getHistory cache hit rate", () => {
  it("is the cached share of the input tokens", () => {
    const { service } = makeService([aUsageRecord({ inputTokens: 1000, cachedInputTokens: 250 })]);

    expect(service.getHistory({ range: "24h" }).cacheHitRate).toBeCloseTo(0.25, 10);
  });

  it("clamps to 1 when cached tokens exceed the reported input", () => {
    const { service } = makeService([aUsageRecord({ inputTokens: 100, cachedInputTokens: 400 })]);

    expect(service.getHistory({ range: "24h" }).cacheHitRate).toBe(1);
  });

  it("is 1 when only cached tokens were reported and no fresh input", () => {
    const { service } = makeService([aUsageRecord({ inputTokens: 0, cachedInputTokens: 500 })]);

    expect(service.getHistory({ range: "24h" }).cacheHitRate).toBe(1);
  });

  it("is 0 when no input tokens were reported at all", () => {
    expect(makeService([]).service.getHistory({ range: "24h" }).cacheHitRate).toBe(0);
    expect(makeService([aUsageRecord()]).service.getHistory({ range: "24h" }).cacheHitRate).toBe(0);
  });
});

describe("UsageHistoryService prune timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("prunes records older than the retention window on every interval", () => {
    const { service, pruneCutoffs } = makeService([], { usageRetentionDays: 30 });

    service.startTimers(1_000);
    expect(pruneCutoffs).toEqual([]);

    vi.advanceTimersByTime(3_000);
    service.stopTimers();

    const expectedCutoff = new Date(Date.parse(NOW) - 30 * DAY_MS).toISOString();
    expect(pruneCutoffs).toEqual([expectedCutoff, expectedCutoff, expectedCutoff]);
  });

  it("stops pruning after stopTimers and tolerates stopping twice", () => {
    const { service, pruneCutoffs } = makeService();

    service.startTimers(1_000);
    vi.advanceTimersByTime(1_000);
    service.stopTimers();
    service.stopTimers();
    vi.advanceTimersByTime(10_000);

    expect(pruneCutoffs).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a single timer when started twice", () => {
    const { service, pruneCutoffs } = makeService();

    service.startTimers(1_000);
    service.startTimers(1_000);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1_000);
    service.stopTimers();

    expect(pruneCutoffs).toHaveLength(1);
  });

  it("defaults to a daily prune", () => {
    const { service, pruneCutoffs } = makeService();

    service.startTimers();
    vi.advanceTimersByTime(DAY_MS - 1);
    expect(pruneCutoffs).toHaveLength(0);
    vi.advanceTimersByTime(1);
    service.stopTimers();

    expect(pruneCutoffs).toHaveLength(1);
  });

  it("unrefs the timer so it never keeps the process alive", () => {
    const unref = vi.fn();
    const realSetInterval = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      ...args: Parameters<typeof setInterval>
    ) => {
      const timer = realSetInterval(...args);
      timer.unref = (() => {
        unref();
        return timer;
      }) as typeof timer.unref;
      return timer;
    }) as typeof setInterval);
    const { service } = makeService();

    service.startTimers(1_000);
    service.stopTimers();
    spy.mockRestore();

    expect(unref).toHaveBeenCalledTimes(1);
  });

  it("logs a failed prune instead of throwing out of the timer", () => {
    const { store } = fakeStore();
    const warnings: string[] = [];
    const service = new UsageHistoryService({
      store: {
        ...store,
        transaction: () => {
          throw new Error("database is locked");
        },
      } as unknown as Store,
      preferences: () => DEFAULT_PREFERENCES,
      clock: () => NOW,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: (message) => {
          warnings.push(message);
        },
        error: () => undefined,
      },
    });

    service.startTimers(1_000);
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow();
    service.stopTimers();

    expect(warnings).toEqual(["usage prune failed", "usage prune failed"]);
  });
});
