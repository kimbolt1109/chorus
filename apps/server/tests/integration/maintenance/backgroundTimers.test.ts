import { afterEach, describe, expect, it, vi } from "vitest";

import {
  startAutomationHarness,
  type AutomationHarness,
} from "@tests/integration/automation/automationHarness.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

vi.setConfig({ testTimeout: 60_000 });

const DAY_MS = 24 * 60 * 60 * 1000;
const BATTERY_POLL_MS = 180_000;
const PERFORMANCE_POLL_MS = 30_000;

describe("background timers through the app factory (integration)", () => {
  const harnesses: AutomationHarness[] = [];

  async function boot(options: Parameters<typeof startAutomationHarness>[0] = {}) {
    const harness = await startAutomationHarness(options);
    harnesses.push(harness);
    return harness;
  }

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.close();
    vi.restoreAllMocks();
    removeTempDirs();
  });

  function intervalsWithDelay(spy: ReturnType<typeof spyOnSetInterval>, delay: number): number {
    return spy.mock.calls.filter(([, ms]) => ms === delay).length;
  }

  function spyOnSetInterval() {
    return vi.spyOn(globalThis, "setInterval");
  }

  it("restarts quota polling at the new interval when the performance profile changes", async () => {
    const setIntervalSpy = spyOnSetInterval();
    const harness = await boot();
    expect(intervalsWithDelay(setIntervalSpy, BATTERY_POLL_MS)).toBe(0);
    expect(intervalsWithDelay(setIntervalSpy, PERFORMANCE_POLL_MS)).toBe(0);

    await harness.call("preferences.update", { patch: { performanceProfile: "battery" } });
    expect(intervalsWithDelay(setIntervalSpy, BATTERY_POLL_MS)).toBe(1);

    await harness.call("preferences.update", { patch: { performanceProfile: "performance" } });
    expect(intervalsWithDelay(setIntervalSpy, PERFORMANCE_POLL_MS)).toBe(1);
    expect(intervalsWithDelay(setIntervalSpy, BATTERY_POLL_MS)).toBe(1);
  });

  it("keeps the running poll when a preferences update leaves the performance profile alone", async () => {
    const setIntervalSpy = spyOnSetInterval();
    const harness = await boot();
    await harness.call("preferences.update", { patch: { performanceProfile: "battery" } });
    const pollIntervals = () =>
      setIntervalSpy.mock.calls.filter(
        ([, ms]) => ms === BATTERY_POLL_MS || ms === PERFORMANCE_POLL_MS,
      ).length;
    const pollIntervalsBefore = pollIntervals();

    await harness.call("preferences.update", { patch: { performanceProfile: "battery" } });
    await harness.call("preferences.update", { patch: { autoSettleDays: 3 } });

    expect(pollIntervalsBefore).toBe(1);
    expect(pollIntervals()).toBe(pollIntervalsBefore);
  });

  it("does not start quota polling on a profile change while background work is off", async () => {
    const setIntervalSpy = spyOnSetInterval();
    const harness = await boot({ startBackgroundWork: false });

    await harness.call("preferences.update", { patch: { performanceProfile: "battery" } });

    expect(intervalsWithDelay(setIntervalSpy, BATTERY_POLL_MS)).toBe(0);
  });

  it("starts the daily usage prune timer with background work and clears it on close", async () => {
    const setIntervalSpy = spyOnSetInterval();
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const harness = await boot();

    const pruneCallIndex = setIntervalSpy.mock.calls.findIndex(([, ms]) => ms === DAY_MS);
    expect(pruneCallIndex).toBeGreaterThanOrEqual(0);
    const pruneTimer = setIntervalSpy.mock.results[pruneCallIndex]?.value;
    expect(clearIntervalSpy).not.toHaveBeenCalledWith(pruneTimer);

    await harness.close();
    harnesses.splice(harnesses.indexOf(harness), 1);

    expect(clearIntervalSpy).toHaveBeenCalledWith(pruneTimer);
  });

  it("runs the event prune beside the usage prune and stops both on close", async () => {
    const setIntervalSpy = spyOnSetInterval();
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const harness = await boot();

    const daily = setIntervalSpy.mock.calls.flatMap(([, ms], index) =>
      ms === DAY_MS ? [setIntervalSpy.mock.results[index]?.value] : [],
    );
    expect(daily).toHaveLength(2);

    await harness.close();
    harnesses.splice(harnesses.indexOf(harness), 1);

    for (const timer of daily) expect(clearIntervalSpy).toHaveBeenCalledWith(timer);
  });

  it("starts no usage prune timer when background work is off", async () => {
    const setIntervalSpy = spyOnSetInterval();

    await boot({ startBackgroundWork: false });

    expect(intervalsWithDelay(setIntervalSpy, DAY_MS)).toBe(0);
  });
});
