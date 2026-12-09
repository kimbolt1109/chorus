import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { finishedSince, groupDigits, timerRemaining, timeUntil, workingNow } from "./todayModel";

describe("workingNow", () => {
  it("lists running threads and busy runs, never a thread that waits on the owner", () => {
    const { shell } = createDemoData();
    const { threads, runs } = workingNow(shell);
    expect(threads.map((thread) => thread.id)).toEqual([
      "backpressure",
      "harbor-layout",
      "ledger-exports",
    ]);
    expect(runs.every((run) => ["planning", "running", "integrating"].includes(run.status))).toBe(
      true,
    );
  });

  it("is empty without a snapshot", () => {
    expect(workingNow(null)).toEqual({ threads: [], runs: [] });
  });
});

describe("finishedSince", () => {
  it("keeps threads that ran and stopped after the last visit, newest first", () => {
    const { shell } = createDemoData();
    const ran = shell.threads.map((thread) =>
      thread.status === "idle" ? { ...thread, lastRunId: "run-" + thread.id } : thread,
    );
    const items = finishedSince({ ...shell, threads: ran }, Date.now() - 6 * 3_600_000);
    expect(items.map((item) => (item.kind === "thread" ? item.thread.id : item.run.id))).toEqual([
      "device-tokens",
      "ledger-import",
    ]);
  });

  it("leaves out a thread that never ran", () => {
    const { shell } = createDemoData();
    expect(finishedSince(shell, 0)).toEqual([]);
  });
});

describe("number and time words", () => {
  it("groups digits with commas", () => {
    expect(groupDigits(412_600_000)).toBe("412,600,000");
    expect(groupDigits(999)).toBe("999");
  });

  it("says how long until a timer fires", () => {
    const now = Date.parse("2026-12-09T10:00:00Z");
    expect(timeUntil("2026-12-09T11:48:00Z", now)).toBe("in 1h 48m");
    expect(timeUntil("2026-12-09T10:12:00Z", now)).toBe("in 12m");
    expect(timeUntil("2026-12-09T10:00:45Z", now)).toBe("in 45s");
    expect(timeUntil("2026-12-11T13:00:00Z", now)).toBe("in 2d 3h");
  });

  it("measures what is left of a timer's wait", () => {
    const now = Date.parse("2026-12-09T10:30:00Z");
    expect(timerRemaining("2026-12-09T10:00:00Z", "2026-12-09T11:00:00Z", now)).toBe(0.5);
    expect(timerRemaining("2026-12-09T10:00:00Z", "2026-12-09T10:10:00Z", now)).toBe(0);
    expect(timerRemaining("2026-12-09T11:00:00Z", "2026-12-09T10:00:00Z", now)).toBe(0);
  });
});
