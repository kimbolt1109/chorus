import {
  DEFAULT_PREFERENCES,
  type ModelPrice,
  type Preferences,
  type ProviderProfile,
} from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Store } from "@/domain/persistence/store.js";
import { USAGE_SUMMARY_MAX_AGE_MS } from "@/domain/usage/usageSummaryMemo.js";
import type { ClaudeLifetimePort } from "@/domain/usage/claudeLifetime.js";
import type { CodexThreadTotalsPort } from "@/domain/usage/codexThreadTotals.js";
import type { ExternalUsageRow, ExternalUsageSource } from "@/domain/usage/externalUsage.js";
import type { UsageScanReport } from "@/domain/usage/externalUsageScanner.js";
import {
  ledgerSourceFor,
  ProviderSessionLedger,
  UsageSummaryService,
  type UsageSummaryStore,
} from "@/domain/usage/usageSummaryService.js";
import { recordingLogger } from "@tests/support/loggers.js";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const PRICE: ModelPrice = { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.2 };

function aRow(overrides: Partial<ExternalUsageRow> = {}): ExternalUsageRow {
  return {
    source: "claude_code",
    sessionId: "s1",
    messageKey: "m1",
    at: "2026-12-09T10:00:00.000Z",
    model: "made-up-model-9",
    projectPath: null,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 40,
    reasoningTokens: 0,
    reportedCostUsd: null,
    startedByChorus: false,
    ...overrides,
  };
}

interface FakeStoreState {
  rows: ExternalUsageRow[];
  sessions: Record<ExternalUsageSource, string[]>;
  earliestSession: string | null;
  version: number;
}

function fakeStore(state: Partial<FakeStoreState> = {}): UsageSummaryStore {
  const sessions = state.sessions ?? { claude_code: [], codex: [], opencode: [] };
  return {
    iterateExternalUsage: () => state.rows ?? [],
    listUsageRecords: () => [],
    listProjects: () => [],
    listProviderSessionIds: (source) => sessions[source],
    earliestProviderSessionAt: () => state.earliestSession ?? null,
    usageDataVersion: () => state.version ?? 0,
  };
}

function report(source: ExternalUsageSource): UsageScanReport {
  return {
    source,
    filesListed: 1,
    filesRead: 1,
    filesFailed: 0,
    rowsWritten: 1,
    skippedLines: 0,
  };
}

interface Gate {
  scan: () => Promise<UsageScanReport[]>;
  release: (reports?: UsageScanReport[]) => void;
  fail: (error: Error) => void;
  started: () => number;
}

/** A scanner whose every pass waits until the test lets it finish. */
function gatedScanner(): { scanner: { scan: Gate["scan"] }; gate: Gate } {
  let started = 0;
  const waiting: Array<{
    resolve: (reports: UsageScanReport[]) => void;
    reject: (error: Error) => void;
  }> = [];
  const scan = (): Promise<UsageScanReport[]> => {
    started += 1;
    return new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
    });
  };
  return {
    scanner: { scan },
    gate: {
      scan,
      started: () => started,
      release: (reports = []) => waiting.shift()?.resolve(reports),
      fail: (error) => waiting.shift()?.reject(error),
    },
  };
}

function build(options: {
  scanner: { scan: () => Promise<UsageScanReport[]>; cancel?: () => void };
  store?: UsageSummaryStore;
  preferences?: Preferences;
  claudeLifetime?: ClaudeLifetimePort;
  codexThreads?: CodexThreadTotalsPort;
}) {
  const { logger, entries } = recordingLogger();
  const service = new UsageSummaryService({
    store: options.store ?? fakeStore(),
    scanner: options.scanner,
    getPreferences: () => options.preferences ?? DEFAULT_PREFERENCES,
    now: () => new Date(),
    ...(options.claudeLifetime === undefined ? {} : { claudeLifetime: options.claudeLifetime }),
    ...(options.codexThreads === undefined ? {} : { codexThreads: options.codexThreads }),
    logger,
  });
  return { service, logs: entries };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("UsageSummaryService.summary", () => {
  it("totals the stored rows and prices them with the owner's custom prices", () => {
    const { scanner } = gatedScanner();
    const { service } = build({
      scanner,
      store: fakeStore({ rows: [aRow()] }),
      preferences: { ...DEFAULT_PREFERENCES, customPrices: { "made-up-model-9": PRICE } },
    });

    const summary = service.summary({ range: "all" });

    expect(summary.range).toBe("all");
    expect(summary.generatedAt).toBe(NOW.toISOString());
    expect(summary.totals.totalTokens).toBe(370);
    expect(summary.totals.valueUsd).toBeCloseTo(0.00036, 8);
    expect(summary.unpricedModels).toEqual([]);
  });

  it("lists a model with no price as unpriced", () => {
    const { scanner } = gatedScanner();
    const { service } = build({ scanner, store: fakeStore({ rows: [aRow()] }) });

    const summary = service.summary({ range: "all" });

    expect(summary.totals.valueUsd).toBeNull();
    expect(summary.unpricedModels).toEqual(["made-up-model-9"]);
  });

  it("counts a row as via Chorus when its session is in the ledger", () => {
    const { scanner } = gatedScanner();
    const store = fakeStore({
      rows: [aRow({ sessionId: "ours" }), aRow({ sessionId: "theirs", messageKey: "m2" })],
      sessions: { claude_code: ["ours"], codex: [], opencode: [] },
      earliestSession: "2026-12-08T09:00:00.000Z",
    });
    const { service } = build({ scanner, store });

    const summary = service.summary({ range: "all" });

    expect(summary.totals.totalTokens).toBe(740);
    expect(summary.totals.viaChorus.totalTokens).toBe(370);
    expect(summary.bySource[0]?.coverage.viaChorusExactSince).toBe("2026-12-08T09:00:00.000Z");
  });

  it("adds the totals Claude Code keeps itself, minus the rows it has stored", () => {
    const { scanner } = gatedScanner();
    const { service } = build({
      scanner,
      store: fakeStore({
        rows: [aRow({ model: "m1", inputTokens: 10, at: "2026-12-01T10:00:00Z" })],
      }),
      claudeLifetime: {
        read: () => ({
          computedThrough: "2026-12-08",
          byModel: { m1: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0 } },
          daily: [],
          firstSessionDate: null,
          totalSessions: null,
        }),
      },
    });

    const summary = service.summary({ range: "all" });

    // 90 more input than the row holds, on top of the row's own 10.
    expect(summary.totals.inputTokens).toBe(100);
    expect(summary.totals.totalTokens).toBe(100 + 20 + 300 + 40);
    expect(summary.bySource[0]?.coverage.detail).toBe("daily_summary");
  });

  it("reads the totals again on every summary, so a changed file shows at once", () => {
    const { scanner } = gatedScanner();
    let lifetimeInput = 100;
    const read = vi.fn(() => ({
      computedThrough: "2026-12-08",
      byModel: { m1: { input: lifetimeInput, output: 0, cacheRead: 0, cacheWrite: 0 } },
      daily: [],
      firstSessionDate: null,
      totalSessions: null,
    }));
    const { service } = build({ scanner, claudeLifetime: { read } });

    expect(service.summary({ range: "all" }).totals.inputTokens).toBe(100);
    lifetimeInput = 250;
    expect(service.summary({ range: "all" }).totals.inputTokens).toBe(250);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("leaves the summary as it was when the port has no totals", () => {
    const { scanner } = gatedScanner();
    const store = fakeStore({ rows: [aRow()] });
    const plain = build({ scanner, store }).service.summary({ range: "all" });

    const withPort = build({ scanner, store, claudeLifetime: { read: () => null } }).service;

    expect(withPort.summary({ range: "all" })).toEqual(plain);
  });

  it("adds the threads Codex lists that the stored rows do not cover", () => {
    const { scanner } = gatedScanner();
    const read = vi.fn(() => [
      {
        id: "gone",
        createdAtMs: Date.parse("2026-11-01T10:00:00.000Z"),
        updatedAtMs: Date.parse("2026-11-01T11:00:00.000Z"),
        model: "m1",
        cwd: null,
        tokens: 4000,
      },
    ]);
    const { service } = build({
      scanner,
      store: fakeStore({ rows: [aRow({ source: "codex", sessionId: "other" })] }),
      codexThreads: { read },
    });

    const summary = service.summary({ range: "all" });

    expect(summary.totals.totalTokens).toBe(370 + 4000);
    expect(summary.totals.sessions).toBe(2);
    expect(summary.bySource[0]?.coverage.detail).toBe("daily_summary");
    service.summary({ range: "all" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("leaves the summary as it was when the port has no threads", () => {
    const { scanner } = gatedScanner();
    const store = fakeStore({ rows: [aRow({ source: "codex" })] });
    const plain = build({ scanner, store }).service.summary({ range: "all" });

    const withPort = build({ scanner, store, codexThreads: { read: () => null } }).service;

    expect(withPort.summary({ range: "all" })).toEqual(plain);
  });

  it("reuses an unchanged summary instead of reloading the rows", () => {
    const { scanner } = gatedScanner();
    const base = fakeStore({ rows: [aRow()] });
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({ scanner, store: { ...base, iterateExternalUsage: load } });

    const first = service.summary({ range: "7d" });
    const second = service.summary({ range: "7d" });

    expect(load).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("keeps the summary after a pass that added nothing, and shows that pass's times", async () => {
    const { scanner, gate } = gatedScanner();
    const base = fakeStore({ rows: [aRow()] });
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({ scanner, store: { ...base, iterateExternalUsage: load } });
    const before = service.summary({ range: "all" });

    const pending = service.rescan();
    expect(service.summary({ range: "all" }).scan.running).toBe(true);
    gate.release([report("claude_code")]);
    await pending;
    const after = service.summary({ range: "all" });

    expect(load).toHaveBeenCalledTimes(1);
    expect(after.scan).toEqual({ running: false, lastFinishedAt: NOW.toISOString() });
    expect(after.bySource[0]?.coverage.lastReadAt).toBe(NOW.toISOString());
    expect(after.totals).toEqual(before.totals);
    expect(before.bySource[0]?.coverage.lastReadAt).toBeNull();
    expect(service.summary({ range: "all" })).toEqual(after);
  });

  it("reloads and includes a new row after the store version rises", () => {
    const { scanner } = gatedScanner();
    const state: FakeStoreState = {
      rows: [aRow()],
      sessions: { claude_code: [], codex: [], opencode: [] },
      earliestSession: null,
      version: 0,
    };
    const base = fakeStore(state);
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({ scanner, store: { ...base, iterateExternalUsage: load } });

    expect(service.summary({ range: "7d" }).totals.totalTokens).toBe(370);
    state.rows = [...state.rows, aRow({ messageKey: "m2" })];
    state.version += 1;
    expect(service.summary({ range: "7d" }).totals.totalTokens).toBe(740);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads when the custom prices change", () => {
    const { scanner } = gatedScanner();
    const preferences: Preferences = { ...DEFAULT_PREFERENCES, customPrices: {} };
    const base = fakeStore({ rows: [aRow()] });
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({
      scanner,
      store: { ...base, iterateExternalUsage: load },
      preferences,
    });

    expect(service.summary({ range: "7d" }).unpricedModels).toEqual(["made-up-model-9"]);
    preferences.customPrices = { "made-up-model-9": PRICE };
    const priced = service.summary({ range: "7d" });
    expect(priced.unpricedModels).toEqual([]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reloads once the reused summary reaches the max age", () => {
    const { scanner } = gatedScanner();
    const base = fakeStore({ rows: [aRow()] });
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({ scanner, store: { ...base, iterateExternalUsage: load } });

    service.summary({ range: "7d" });
    vi.advanceTimersByTime(USAGE_SUMMARY_MAX_AGE_MS);
    service.summary({ range: "7d" });

    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps a separate reused summary per range", () => {
    const { scanner } = gatedScanner();
    const base = fakeStore({ rows: [aRow()] });
    const load = vi.fn(base.iterateExternalUsage);
    const { service } = build({ scanner, store: { ...base, iterateExternalUsage: load } });

    service.summary({ range: "7d" });
    service.summary({ range: "all" });
    expect(load).toHaveBeenCalledTimes(2);
    service.summary({ range: "7d" });
    service.summary({ range: "all" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reports no scan before the first one has finished", () => {
    const { scanner } = gatedScanner();
    const { service } = build({ scanner });

    expect(service.summary({ range: "today" }).scan).toEqual({
      running: false,
      lastFinishedAt: null,
    });
  });
});

describe("UsageSummaryService.rescan", () => {
  it("runs one scan and returns the state it ended in", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    const pending = service.rescan();
    expect(service.summary({ range: "all" }).scan).toEqual({ running: true, lastFinishedAt: null });
    gate.release([report("claude_code")]);

    expect(await pending).toEqual({ running: false, lastFinishedAt: NOW.toISOString() });
    expect(gate.started()).toBe(1);
  });

  it("makes a rescan during a scan wait for the running scan instead of starting another", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    const first = service.rescan();
    const second = service.rescan();
    gate.release();

    expect(await second).toEqual(await first);
    expect(gate.started()).toBe(1);
  });

  it("can run again once the previous scan is done", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    const first = service.rescan();
    gate.release();
    await first;
    const second = service.rescan();
    gate.release();
    await second;

    expect(gate.started()).toBe(2);
  });

  it("shows when each tool was last read, once a scan has read it", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({
      scanner,
      store: fakeStore({ rows: [aRow(), aRow({ source: "codex", messageKey: "m2" })] }),
    });

    const pending = service.rescan();
    gate.release([report("claude_code")]);
    await pending;

    const bySource = service.summary({ range: "all" }).bySource;
    expect(bySource.find((entry) => entry.source === "claude_code")?.coverage.lastReadAt).toBe(
      NOW.toISOString(),
    );
    expect(bySource.find((entry) => entry.source === "codex")?.coverage.lastReadAt).toBeNull();
  });

  it("rejects when the scan fails, and is no longer running afterwards", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    const pending = service.rescan();
    const settled = expect(pending).rejects.toThrow("disk gone");
    gate.fail(new Error("disk gone"));
    await settled;

    expect(service.summary({ range: "all" }).scan).toEqual({
      running: false,
      lastFinishedAt: null,
    });
  });
});

describe("UsageSummaryService timers", () => {
  it("scans first after the first delay, then every interval", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    service.start({ intervalMs: 1000, firstDelayMs: 200 });
    await vi.advanceTimersByTimeAsync(199);
    expect(gate.started()).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(gate.started()).toBe(1);
    gate.release();
    await vi.advanceTimersByTimeAsync(999);
    expect(gate.started()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(gate.started()).toBe(2);
    gate.release();
    await service.stop();
  });

  it("never starts a scan while one is still running", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(gate.started()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(gate.started()).toBe(1);

    gate.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(gate.started()).toBe(2);
    gate.release();
    await service.stop();
  });

  it("logs a failing scan, keeps running, and scans again next interval", async () => {
    const { scanner, gate } = gatedScanner();
    const { service, logs } = build({ scanner });

    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    gate.fail(new Error("disk gone"));
    await vi.advanceTimersByTimeAsync(0);

    expect(logs.filter((entry) => entry.level === "warn")).toHaveLength(1);
    expect(logs[0]?.message).toBe("usage scan failed");
    expect(JSON.stringify(logs[0]?.fields)).toContain("disk gone");

    await vi.advanceTimersByTimeAsync(100);
    expect(gate.started()).toBe(2);
    gate.release();
    await service.stop();
  });

  it("stop clears the timers, so no scan starts after it", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await service.stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(gate.started()).toBe(0);
  });

  it("stop waits for the scan that is running and starts no further one", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });
    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);

    let stopped = false;
    const stopping = service.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(stopped).toBe(false);

    gate.release();
    await stopping;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(stopped).toBe(true);
    expect(gate.started()).toBe(1);
  });

  it("stop asks the running scan to cancel before it waits, so shutting down is quick", async () => {
    const { scanner, gate } = gatedScanner();
    let cancels = 0;
    const { service } = build({
      scanner: {
        ...scanner,
        cancel: () => {
          cancels += 1;
          gate.release();
        },
      },
    });
    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);

    await service.stop();

    expect(cancels).toBe(1);
    expect(gate.started()).toBe(1);
  });

  it("stop cancels nothing when no scan is running", async () => {
    const { scanner } = gatedScanner();
    let cancels = 0;
    const { service } = build({ scanner: { ...scanner, cancel: () => (cancels += 1) } });
    service.start({ intervalMs: 100, firstDelayMs: 100 });

    await service.stop();

    expect(cancels).toBe(0);
  });

  it("uses a ten minute interval and a five second first delay by default", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    service.start();
    await vi.advanceTimersByTimeAsync(4999);
    expect(gate.started()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.started()).toBe(1);
    gate.release();
    await vi.advanceTimersByTimeAsync(599_999);
    expect(gate.started()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.started()).toBe(2);
    gate.release();
    await service.stop();
  });

  it("restarting replaces the timer instead of running two", async () => {
    const { scanner, gate } = gatedScanner();
    const { service } = build({ scanner });

    service.start({ intervalMs: 100, firstDelayMs: 100 });
    service.start({ intervalMs: 100, firstDelayMs: 100 });
    await vi.advanceTimersByTimeAsync(100);

    expect(gate.started()).toBe(1);
    gate.release();
    await service.stop();
  });
});

function profile(overrides: Partial<ProviderProfile> & Pick<ProviderProfile, "kind">) {
  return { id: "p1", ...overrides };
}

describe("ledgerSourceFor", () => {
  it.each([
    ["claude", undefined, "claude_code"],
    ["codex", undefined, "codex"],
    ["acp", "opencode", "opencode"],
  ] as const)("maps a %s profile (flavor %s) to %s", (kind, flavor, expected) => {
    expect(ledgerSourceFor(profile({ kind, ...(flavor === undefined ? {} : { flavor }) }))).toBe(
      expected,
    );
  });

  it.each([
    ["acp", "agy"],
    ["acp", "generic"],
    ["acp", undefined],
    ["qwen", undefined],
    ["hermes", undefined],
    ["tui", undefined],
    ["replay", undefined],
  ] as const)("skips a %s profile (flavor %s)", (kind, flavor) => {
    expect(
      ledgerSourceFor(profile({ kind, ...(flavor === undefined ? {} : { flavor }) })),
    ).toBeNull();
  });
});

describe("ProviderSessionLedger", () => {
  function ledger() {
    const recorded: Array<Parameters<Store["recordProviderSession"]>[0]> = [];
    const instance = new ProviderSessionLedger({
      store: { recordProviderSession: (entry) => void recorded.push(entry) },
      clock: () => "2026-12-09T08:00:00.000Z",
    });
    return { instance, recorded };
  }

  it("records the session of a Claude thread under claude_code", () => {
    const { instance, recorded } = ledger();

    instance.note({
      threadId: "t1",
      nativeSessionId: "native-1",
      profile: profile({ kind: "claude" }),
    });

    expect(recorded).toEqual([
      {
        source: "claude_code",
        sessionId: "native-1",
        threadId: "t1",
        at: "2026-12-09T08:00:00.000Z",
      },
    ]);
  });

  it("records an OpenCode session under opencode", () => {
    const { instance, recorded } = ledger();

    instance.note({
      threadId: "t2",
      nativeSessionId: "native-2",
      profile: profile({ kind: "acp", flavor: "opencode" }),
    });

    expect(recorded.map((entry) => entry.source)).toEqual(["opencode"]);
  });

  it("records nothing for a tool whose usage is not read from its own records", () => {
    const { instance, recorded } = ledger();

    instance.note({
      threadId: "t3",
      nativeSessionId: "native-3",
      profile: profile({ kind: "acp", flavor: "agy" }),
    });
    instance.note({
      threadId: "t4",
      nativeSessionId: "native-4",
      profile: profile({ kind: "tui" }),
    });

    expect(recorded).toEqual([]);
  });
});
