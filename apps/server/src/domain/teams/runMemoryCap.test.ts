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

describe("making room for waiting work", () => {
  /** A PC with `room` for that many more agents, and chats that each hold an agent's worth. */
  function crowded(room: number, chats: number, wanted = 1) {
    const state = { room, chats, open: 1, asked: 0 };
    const { cap } = capped(() => state.room);
    const rest = async (hasRoom: () => boolean): Promise<string[]> => {
      state.asked += 1;
      const rested: string[] = [];
      while (!hasRoom() && state.chats > 0) {
        state.chats -= 1;
        state.room += 1;
        rested.push(`chat-${state.chats}`);
      }
      return rested;
    };
    const make = () =>
      cap.makeRoom(
        RUN,
        () => open(state.open),
        () => wanted,
        rest,
      );
    return { state, cap, make };
  }

  it("rests sessions until the run has room for all its agents, and no more", async () => {
    const { state, cap, make } = crowded(0, 5);
    expect(cap.slotLimit(RUN, open(1))).toBe(1);
    expect(await make()).toBe(true);
    expect(state.chats).toBe(3);
    expect(cap.slotLimit(RUN, open(1))).toBe(3);
  });

  it("goes on charging for an agent that has only just started", async () => {
    const { state, cap, make } = crowded(1, 1);
    expect(cap.slotLimit(RUN, open(0))).toBe(1);
    // Free memory still shows the room this one is about to take.
    expect(cap.slotLimit(RUN, open(1))).toBe(1);
    expect(await make()).toBe(true);
    expect(state.room).toBe(2);
    expect(cap.slotLimit(RUN, open(1))).toBe(2);
  });

  it("rests sessions beside a free slot when the waiting task needs two", async () => {
    const { state, cap, make } = crowded(1, 5, 2);
    expect(cap.slotLimit(RUN, open(1))).toBe(2);
    expect(await make()).toBe(true);
    expect(state.chats).toBe(4);
    expect(cap.slotLimit(RUN, open(1))).toBe(3);
  });

  it("asks for nothing when nothing waits for memory", async () => {
    const { state, make } = crowded(0, 5, 0);
    expect(await make()).toBe(false);
    expect(state.asked).toBe(0);
  });

  it("asks for nothing while a slot is free, or when memory is not short", async () => {
    const free = crowded(1, 5);
    expect(await free.make()).toBe(false);
    const plenty = crowded(9, 5);
    expect(await plenty.make()).toBe(false);
    expect([free.state.asked, plenty.state.asked]).toEqual([0, 0]);
  });

  it("says that nothing came of it when no session could rest", async () => {
    const { state, make } = crowded(0, 0);
    expect(await make()).toBe(false);
    expect(state.asked).toBe(1);
  });

  it("asks once at a time", async () => {
    const { cap } = capped(() => 0);
    let done = (): void => undefined;
    const rest = vi.fn(() => new Promise<string[]>((resolve) => (done = () => resolve(["a"]))));
    const make = () =>
      cap.makeRoom(
        RUN,
        () => open(1),
        () => 1,
        rest,
      );
    const first = make();
    expect(await make()).toBe(false);
    done();
    expect(await first).toBe(true);
    expect(rest).toHaveBeenCalledTimes(1);
  });
});
