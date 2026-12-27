import type { SchedulerInput, TeamRun } from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_BYTES, MEMORY_REREAD_MS, MEMORY_RESERVE_BYTES } from "./memoryCap.js";
import { RunMemoryCap } from "./runMemoryCap.js";

const RUN = { id: "run-1", options: { maxParallel: 3 } } as TeamRun;

function open(workers: number, reviewers = 0): SchedulerInput["active"] {
  return { workers: { a: workers }, reviewers: { b: reviewers }, judges: {}, merging: false };
}

function capped(roomFor: () => number) {
  const notes: string[] = [];
  const memory = { freeBytes: () => MEMORY_RESERVE_BYTES + roomFor() * AGENT_MEMORY_BYTES };
  return { notes, cap: new RunMemoryCap(memory, (_, text) => notes.push(text)) };
}

describe("RunMemoryCap", () => {
  it("allows the run's own limit when there is no reading of free memory", () => {
    const cap = new RunMemoryCap(undefined, () => undefined);
    expect(cap.slotLimit(RUN, open(0))).toBe(3);
  });

  it("allows the agents that are open plus those that still fit, and at least one", () => {
    expect(capped(() => 1).cap.slotLimit(RUN, open(1))).toBe(2);
    expect(capped(() => 0).cap.slotLimit(RUN, open(0))).toBe(1);
    expect(capped(() => 9).cap.slotLimit(RUN, open(1, 1))).toBe(3);
  });

  it("says once when memory gets short and once when it is back", () => {
    let room = 0;
    const { cap, notes } = capped(() => room);
    cap.slotLimit(RUN, open(1));
    cap.slotLimit(RUN, open(1));
    room = 9;
    cap.slotLimit(RUN, open(0));
    cap.slotLimit(RUN, open(0));
    expect(notes).toEqual([
      "Memory is short: running 1 agent at a time instead of 3.",
      "Memory is back: running 3 agents at a time.",
    ]);
  });
});

describe("looking at free memory again", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("happens by itself while work waits for memory, with a fresh reading", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let room = 0;
    const { cap } = capped(() => room);
    const limits: number[] = [];
    const drain = (): void => {
      limits.push(cap.slotLimit(RUN, open(1)));
      cap.lookAgainLater(true, drain);
    };
    drain();
    vi.advanceTimersByTime(MEMORY_REREAD_MS - 1);
    expect(limits).toEqual([1]);

    room = 9;
    vi.advanceTimersByTime(1);
    expect(limits).toEqual([1, 3]);
    // Memory is back, so nothing is left to look for.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not happen when nothing waits, and not after the run has stopped", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { cap } = capped(() => 0);
    const look = vi.fn();
    cap.slotLimit(RUN, open(1));
    cap.lookAgainLater(false, look);
    expect(vi.getTimerCount()).toBe(0);

    cap.lookAgainLater(true, look);
    cap.lookAgainLater(true, look);
    expect(vi.getTimerCount()).toBe(1);
    cap.stopLooking();
    vi.advanceTimersByTime(10 * MEMORY_REREAD_MS);
    expect(look).not.toHaveBeenCalled();
  });
});
