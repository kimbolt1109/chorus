import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScheduler } from "./scheduler.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createScheduler", () => {
  it("resolves every wait immediately when stepDelayMs is 0", async () => {
    const scheduler = createScheduler({ stepDelayMs: 0, speedFactor: 4 });
    const controller = new AbortController();
    const done = vi.fn();
    void scheduler.delay(60_000, controller.signal).then(done);
    void scheduler.tick(controller.signal).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("waits a zero delay on an immediate instead of arming a timer", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const scheduler = createScheduler({ stepDelayMs: 0, speedFactor: 1 });
    const done = vi.fn();
    void scheduler.tick(new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledOnce();
    expect(timers).not.toHaveBeenCalled();
    timers.mockRestore();
  });

  it("waits the requested delay for a scripted delay step", async () => {
    const scheduler = createScheduler({ stepDelayMs: 40, speedFactor: 1 });
    const done = vi.fn();
    void scheduler.delay(100, new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(99);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it("scales ticks and delays by the speed factor", async () => {
    const scheduler = createScheduler({ stepDelayMs: 10, speedFactor: 4 });
    const signal = new AbortController().signal;
    const tick = vi.fn();
    const delay = vi.fn();
    void scheduler.tick(signal).then(tick);
    void scheduler.delay(50, signal).then(delay);
    await vi.advanceTimersByTimeAsync(39);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledOnce();
    expect(delay).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(160);
    expect(delay).toHaveBeenCalledOnce();
  });

  it("resolves a pending wait as soon as the signal aborts", async () => {
    const scheduler = createScheduler({ stepDelayMs: 40, speedFactor: 1 });
    const controller = new AbortController();
    const done = vi.fn();
    void scheduler.delay(10_000, controller.signal).then(done);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledOnce();
  });

  it("returns at once for a wait that starts after the signal aborted", async () => {
    const scheduler = createScheduler({ stepDelayMs: 40, speedFactor: 1 });
    const controller = new AbortController();
    controller.abort();
    const done = vi.fn();
    void scheduler.tick(controller.signal).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledOnce();
  });
});
