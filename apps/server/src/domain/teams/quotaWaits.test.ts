import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { aProviderEntry, aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

import { QuotaWaits } from "./quotaWaits.js";
import { TeamPersistence } from "./teamPersistence.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-27T10:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

function waits(isReadable = true) {
  const rig = createStreamRig({ providers: () => [] });
  rig.unitOfWork.run((tx) => {
    tx.putTeamRun(aTeamRun({ id: "run-1" }));
    for (const id of ["a", "b"]) tx.putTeamTask(aTeamTask({ id, runId: "run-1", status: "ready" }));
  });
  const log: string[] = [];
  const entry = aProviderEntry("claude");
  const quotaWaits = new QuotaWaits({
    runId: "run-1",
    persistence: new TeamPersistence(rig.store, rig.unitOfWork),
    providers: {
      getEntry: () => entry,
      refreshQuota: (id) => {
        log.push(`read ${id} at +${(Date.now() - START) / MINUTE}`);
        return isReadable ? Promise.resolve(entry) : Promise.reject(new Error("offline"));
      },
    },
    onWake: () => log.push("wake"),
  });
  const park = (taskId: string, hours: number, profileId = "claude") => {
    const opensAt = START + hours * HOUR;
    const until = opensAt + MINUTE;
    quotaWaits.park({
      type: "park_task",
      taskId,
      profileId,
      opensAt,
      until,
      canStartAnyway: false,
    });
  };
  const messages = () => rig.store.listTeamMessages("run-1", { limit: 10 });
  return { quotaWaits, park, log, messages };
}

describe("the end of a wait for quota", () => {
  it("reads the account's quota and has the scheduler look, at the first of several times", async () => {
    const { quotaWaits, park, log } = waits();
    park("a", 3);
    park("b", 2, "codex");
    quotaWaits.wakeLater();
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(log).toEqual(["read codex at +121", "wake"]);
    quotaWaits.wakeLater();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(log.slice(2)).toEqual(["read claude at +181", "wake"]);
  });

  it("wakes the run also when the quota cannot be read", async () => {
    const { quotaWaits, park, log } = waits(false);
    park("a", 1);
    quotaWaits.wakeLater();
    await vi.advanceTimersByTimeAsync(HOUR + MINUTE);
    expect(log).toEqual(["read claude at +61", "wake"]);
  });

  it("comes within minutes when the clock was set ahead or the computer slept", async () => {
    const { quotaWaits, park, log } = waits();
    park("a", 5);
    quotaWaits.wakeLater();
    vi.setSystemTime(START + 6 * HOUR);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(log).toEqual(["read claude at +365", "wake"]);
  });

  it("does not come once the run is stopped, or when nothing waits", async () => {
    const { quotaWaits, park, log } = waits();
    quotaWaits.wakeLater();
    park("a", 1);
    quotaWaits.wakeLater();
    quotaWaits.stop();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(log).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the word to the owner", () => {
  it("comes once for each account and reset, whatever number of tasks waits for it", () => {
    const { park, messages } = waits();
    park("a", 2);
    park("b", 2);
    expect(messages()).toHaveLength(1);
    park("a", 3);
    expect(messages()).toHaveLength(2);
  });

  it("is addressed to them when the wait is long", () => {
    const { park, messages } = waits();
    park("a", 5);
    park("b", 7);
    expect(messages().map(({ to }) => to)).toEqual(["all", "user"]);
  });
});
