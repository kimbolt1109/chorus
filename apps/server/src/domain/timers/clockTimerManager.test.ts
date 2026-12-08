import { describe, expect, it, vi } from "vitest";
import { ClockTimerManager } from "./clockTimerManager.js";
import type { MessageDispatcherPort, TimedMessage, TimerStorePort } from "./timerModel.js";

describe("ClockTimerManager", () => {
  it("creates, tracks, and cancels a timer", () => {
    vi.useFakeTimers();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher);

    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const timer = manager.createTimer(
      {
        hours: 11,
        minutes: 0,
        ampm: "AM",
        message: "Check test status",
        terminalHandles: ["term_123"],
      },
      now,
    );

    expect(timer.status).toBe("scheduled");
    expect(timer.message).toBe("Check test status");
    expect(timer.terminalHandles).toEqual(["term_123"]);

    const summary = manager.getTimer(timer.id, now);
    expect(summary?.remainingFormatted).toBe("01:00:00");

    const cancelled = manager.cancelTimer(timer.id);
    expect(cancelled.status).toBe("cancelled");

    // Fast forward 1 hour: dispatcher should not be called because it was cancelled
    vi.advanceTimersByTime(3600 * 1000);
    expect(dispatcher.sendMessage).not.toHaveBeenCalled();

    manager.dispose();
    vi.useRealTimers();
  });

  it("dispatches message when time arrives", async () => {
    vi.useFakeTimers();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher);

    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const timer = manager.createTimer(
      {
        hours: 10,
        minutes: 30,
        ampm: "AM",
        message: "30-minute reminder",
        terminalHandles: ["term_active"],
      },
      now,
    );

    expect(dispatcher.sendMessage).not.toHaveBeenCalled();

    // Advance 30 minutes
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

    expect(dispatcher.sendMessage).toHaveBeenCalledWith("term_active", "30-minute reminder");
    const updated = manager.getTimer(timer.id, new Date(now.getTime() + 30 * 60 * 1000));
    expect(updated?.status).toBe("sent");

    manager.dispose();
    vi.useRealTimers();
  });

  it("fans a single timer out to every targeted terminal across projects", async () => {
    vi.useFakeTimers();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher);

    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const timer = manager.createTimer(
      {
        hours: 10,
        minutes: 15,
        ampm: "AM",
        message: "Standup in 15",
        terminalHandles: ["term_trim", "term_upstage", "term_darwin"],
      },
      now,
    );

    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(3);
    const updated = manager.getTimer(timer.id, new Date(now.getTime() + 15 * 60 * 1000));
    expect(updated?.status).toBe("sent");
    expect(updated?.deliveries?.every((d) => d.status === "sent")).toBe(true);

    manager.dispose();
    vi.useRealTimers();
  });

  it("marks a timer partial when some terminals accept and others fail", async () => {
    vi.useFakeTimers();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn(async (handle: string) => {
        if (handle === "term_dead") {
          throw new Error("terminal closed");
        }
      }),
    };
    const manager = new ClockTimerManager(dispatcher);

    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const timer = manager.createTimer(
      {
        hours: 10,
        minutes: 5,
        ampm: "AM",
        message: "Ping both",
        terminalHandles: ["term_alive", "term_dead"],
      },
      now,
    );

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    const updated = manager.getTimer(timer.id, new Date(now.getTime() + 5 * 60 * 1000));
    expect(updated?.status).toBe("partial");
    expect(updated?.deliveries).toEqual([
      { terminalHandle: "term_alive", status: "sent" },
      { terminalHandle: "term_dead", status: "failed", error: "terminal closed" },
    ]);
    expect(updated?.error).toContain("term_dead");
    expect(updated?.deliveredAt).toBeDefined();

    manager.dispose();
    vi.useRealTimers();
  });

  it("marks a timer failed only when every terminal rejects the message", async () => {
    vi.useFakeTimers();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const manager = new ClockTimerManager(dispatcher);

    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const timer = manager.createTimer(
      {
        hours: 10,
        minutes: 5,
        ampm: "AM",
        message: "Ping all",
        terminalHandles: ["term_a", "term_b"],
      },
      now,
    );

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    const updated = manager.getTimer(timer.id, new Date(now.getTime() + 5 * 60 * 1000));
    expect(updated?.status).toBe("failed");
    expect(updated?.deliveredAt).toBeUndefined();
    expect(updated?.error).toContain("term_a");

    manager.dispose();
    vi.useRealTimers();
  });

  it("rejects a timer with no targeted terminals", () => {
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher);

    expect(() =>
      manager.createTimer({
        hours: 10,
        minutes: 0,
        ampm: "AM",
        message: "nowhere to go",
        terminalHandles: [],
      }),
    ).toThrow("at least one terminalHandle");

    manager.dispose();
  });
});

/** In-memory stand-in for the JSON file store. */
class FakeTimerStore implements TimerStorePort {
  saved: TimedMessage[] = [];

  async load(): Promise<readonly TimedMessage[]> {
    return this.saved;
  }

  async save(timers: readonly TimedMessage[]): Promise<void> {
    this.saved = [...timers];
  }
}

describe("ClockTimerManager persistence", () => {
  it("saves a newly scheduled timer so it survives a restart", async () => {
    const store = new FakeTimerStore();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, { store });

    manager.createTimer(
      {
        hours: 11,
        minutes: 0,
        ampm: "AM",
        message: "Check test status",
        terminalHandles: ["term_123"],
      },
      new Date(2026, 9, 19, 10, 0, 0, 0),
    );

    await vi.waitFor(() => expect(store.saved).toHaveLength(1));
    expect(store.saved[0]?.message).toBe("Check test status");

    manager.dispose();
  });

  it("restores a pending timer and delivers it when its time arrives", async () => {
    vi.useFakeTimers();
    const store = new FakeTimerStore();
    const now = new Date(2026, 9, 19, 10, 0, 0, 0);

    store.saved = [
      {
        id: "timer_restored",
        targetTime: "10:30 AM",
        targetTimestamp: now.getTime() + 30 * 60 * 1000,
        message: "Persisted reminder",
        terminalHandles: ["term_456"],
        status: "scheduled",
        createdAt: now.getTime(),
        isTomorrow: false,
        totalDurationMs: 30 * 60 * 1000,
      },
    ];

    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, { store });

    const restored = await manager.restore(now);
    expect(restored).toBe(1);

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(dispatcher.sendMessage).toHaveBeenCalledWith("term_456", "Persisted reminder");

    manager.dispose();
    vi.useRealTimers();
  });

  it("delivers an overdue timer immediately after a downtime", async () => {
    const store = new FakeTimerStore();
    const now = new Date(2026, 9, 19, 10, 0, 0, 0);

    store.saved = [
      {
        id: "timer_overdue",
        targetTime: "09:00 AM",
        targetTimestamp: now.getTime() - 60 * 60 * 1000,
        message: "Missed while the backend was down",
        terminalHandles: ["term_789"],
        status: "scheduled",
        createdAt: now.getTime() - 2 * 60 * 60 * 1000,
        isTomorrow: false,
        totalDurationMs: 60 * 60 * 1000,
      },
    ];

    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, { store });

    await manager.restore(now);
    await vi.waitFor(() => expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1));
    expect(dispatcher.sendMessage).toHaveBeenCalledWith(
      "term_789",
      "Missed while the backend was down",
    );

    manager.dispose();
  });

  it("drops a cancelled timer from the store", async () => {
    const store = new FakeTimerStore();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, { store });

    const timer = manager.createTimer(
      {
        hours: 11,
        minutes: 0,
        ampm: "AM",
        message: "Cancel me",
        terminalHandles: ["term_123"],
      },
      new Date(2026, 9, 19, 10, 0, 0, 0),
    );
    await vi.waitFor(() => expect(store.saved).toHaveLength(1));

    manager.cancelTimer(timer.id);
    await vi.waitFor(() => expect(store.saved).toHaveLength(0));

    manager.dispose();
  });

  it("reports persistence failures without breaking scheduling", async () => {
    const failing: TimerStorePort = {
      load: async () => [],
      save: async () => {
        throw new Error("disk full");
      },
    };
    const onError = vi.fn();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, { store: failing, onError });

    const timer = manager.createTimer(
      {
        hours: 11,
        minutes: 0,
        ampm: "AM",
        message: "Still works",
        terminalHandles: ["term_123"],
      },
      new Date(2026, 9, 19, 10, 0, 0, 0),
    );

    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(manager.getTimer(timer.id)?.status).toBe("scheduled");

    manager.dispose();
  });
});

describe("ClockTimerManager sendNow, retry, clearFinished and watchdog", () => {
  it("dispatches immediately via sendNow and retries only failed targets", async () => {
    let failSecond = true;
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn(async (handle: string) => {
        if (handle === "term_b" && failSecond) {
          throw new Error("temporarily busy");
        }
      }),
    };
    const manager = new ClockTimerManager(dispatcher);

    const sent = await manager.sendNow({
      message: "Run tests",
      terminalHandles: ["term_a", "term_b"],
    });
    expect(sent.status).toBe("partial");
    expect(sent.error).toContain("term_b");

    failSecond = false;
    const retried = await manager.retryTimer(sent.id);
    expect(retried.status).toBe("sent");
    expect(retried.error).toBeUndefined();
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(3);

    // clearFinished removes sent/partial/failed/cancelled but keeps scheduled timers.
    manager.createTimer(
      {
        hours: 11,
        minutes: 0,
        ampm: "AM",
        message: "Keep me",
        terminalHandles: ["term_a"],
      },
      new Date(2026, 9, 19, 10, 0, 0, 0),
    );
    expect(manager.clearFinished()).toBe(1);
    expect(manager.listTimers()).toHaveLength(1);
    expect(manager.listTimers()[0]?.status).toBe("scheduled");

    manager.dispose();
  });

  it("fires a drifted timer once via the sleep/wake watchdog without double-sending", async () => {
    vi.useFakeTimers();
    let currentMs = new Date(2026, 9, 19, 10, 0, 0, 0).getTime();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, {
      watchdogIntervalMs: 1000,
      nowFn: () => currentMs,
    });

    manager.createTimer(
      {
        hours: 10,
        minutes: 10,
        ampm: "AM",
        message: "Wake up",
        terminalHandles: ["term_a"],
      },
      new Date(currentMs),
    );

    // Simulate laptop waking up 15 minutes later while setTimeout didn't advance yet.
    currentMs += 15 * 60 * 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);

    // Even when original setTimeout elapses later, it must NOT double-fire.
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);

    manager.dispose();
    vi.useRealTimers();
  });

  it("rejects concurrent retry calls and cancellation while a timer is in flight", async () => {
    let releaseDispatch!: () => void;
    let calls = 0;
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("initial failure");
        }
        await new Promise<void>((resolve) => {
          releaseDispatch = resolve;
        });
      }),
    };
    const manager = new ClockTimerManager(dispatcher);

    const failed = await manager.sendNow({
      message: "Check build",
      terminalHandles: ["term_a"],
    });
    expect(failed.status).toBe("failed");

    const firstRetry = manager.retryTimer(failed.id);
    await expect(manager.retryTimer(failed.id)).rejects.toThrow(/already being retried/);
    expect(() => manager.cancelTimer(failed.id)).toThrow(/currently delivering/);

    releaseDispatch();
    const resolved = await firstRetry;
    expect(resolved.status).toBe("sent");
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(2);

    manager.dispose();
  });
});

describe("ClockTimerManager timers that were asleep", () => {
  it("fires a timer once when the clock jumps past its moment", async () => {
    vi.useFakeTimers();
    let currentMs = new Date(2026, 9, 19, 10, 0, 0, 0).getTime();
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, {
      watchdogIntervalMs: 1000,
      nowFn: () => currentMs,
    });

    const timer = manager.createTimer(
      {
        hours: 10,
        minutes: 1,
        ampm: "AM",
        message: "Moment passes during sleep",
        terminalHandles: ["term_a"],
      },
      new Date(currentMs),
    );
    expect(timer.targetTimestamp - currentMs).toBe(60_000);

    // The clock jumps an hour ahead while the timer queue does not advance.
    currentMs += 3_600_000;
    await vi.advanceTimersByTimeAsync(1000);

    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);
    expect(manager.getTimer(timer.id, new Date(currentMs))?.status).toBe("sent");

    // The original setTimeout still falls due later; it must not send the message again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);

    manager.dispose();
    vi.useRealTimers();
  });

  it("fires a restored timer whose moment passed while the app was closed, once", async () => {
    vi.useFakeTimers();
    const now = new Date(2026, 9, 19, 10, 0, 0, 0);
    const store = new FakeTimerStore();
    store.saved = [
      {
        id: "timer_closed",
        targetTime: "09:30 AM",
        targetTimestamp: now.getTime() - 30 * 60 * 1000,
        message: "Due while the app was closed",
        terminalHandles: ["term_c"],
        status: "scheduled",
        createdAt: now.getTime() - 2 * 60 * 60 * 1000,
        isTomorrow: false,
        totalDurationMs: 30 * 60 * 1000,
      },
    ];
    const dispatcher: MessageDispatcherPort = {
      sendMessage: vi.fn().mockResolvedValue(undefined),
    };
    const manager = new ClockTimerManager(dispatcher, {
      store,
      watchdogIntervalMs: 1000,
      nowFn: () => now.getTime(),
    });

    const restored = await manager.restore(now);
    expect(restored).toBe(1);
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);

    // Two more watchdog ticks must not deliver the restored timer again.
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(dispatcher.sendMessage).toHaveBeenCalledTimes(1);
    expect(dispatcher.sendMessage).toHaveBeenCalledWith("term_c", "Due while the app was closed");

    manager.dispose();
    vi.useRealTimers();
  });
});
