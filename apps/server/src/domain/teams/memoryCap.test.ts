import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_BYTES,
  FreeMemoryTracker,
  isMemoryShort,
  MEMORY_REREAD_MS,
  MEMORY_RESERVE_BYTES,
  memoryParallelCap,
} from "./memoryCap.js";

function trackerWith(initialFreeBytes: number): {
  tracker: FreeMemoryTracker;
  setFree: (bytes: number) => void;
  advance: (ms: number) => void;
  reads: () => number;
} {
  let free = initialFreeBytes;
  let nowMs = 1_000_000;
  let reads = 0;
  const tracker = new FreeMemoryTracker(
    {
      freeBytes: () => {
        reads += 1;
        return free;
      },
    },
    () => nowMs,
  );
  return {
    tracker,
    setFree: (bytes) => {
      free = bytes;
    },
    advance: (ms) => {
      nowMs += ms;
    },
    reads: () => reads,
  };
}

describe("FreeMemoryTracker", () => {
  it("charges each agent dispatched since the reading and does not read again", () => {
    const { tracker, reads } = trackerWith(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 5);

    expect(tracker.freeBytes(0)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 5);
    expect(tracker.freeBytes(2)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 3);
    expect(reads()).toBe(1);
  });

  it("reads again once the reading is older than the re-read interval", () => {
    const { tracker, setFree, advance, reads } = trackerWith(MEMORY_RESERVE_BYTES);

    expect(tracker.freeBytes(0)).toBe(MEMORY_RESERVE_BYTES);
    setFree(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 4);
    advance(MEMORY_REREAD_MS - 1);
    expect(tracker.freeBytes(0)).toBe(MEMORY_RESERVE_BYTES);
    expect(reads()).toBe(1);

    advance(1);
    expect(tracker.freeBytes(0)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 4);
    expect(reads()).toBe(2);
  });

  it("charges only the agents dispatched after a fresh reading", () => {
    const { tracker, setFree, advance } = trackerWith(MEMORY_RESERVE_BYTES);

    tracker.freeBytes(3);
    setFree(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 4);
    advance(MEMORY_REREAD_MS);

    expect(tracker.freeBytes(3)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 4);
    expect(tracker.freeBytes(4)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 3);
  });

  it("reads again when fewer agents are open than when the reading was taken", () => {
    const { tracker, setFree, reads } = trackerWith(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES);

    tracker.freeBytes(2);
    setFree(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 3);

    expect(tracker.freeBytes(1)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 3);
    expect(reads()).toBe(2);
  });

  it("reads again when it is told to forget its reading", () => {
    const { tracker, setFree } = trackerWith(MEMORY_RESERVE_BYTES);
    tracker.freeBytes(1);
    setFree(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES);

    tracker.forget();

    expect(tracker.freeBytes(1)).toBe(MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES);
  });

  it("adds what came free to its reading and never takes from it", () => {
    const tracker = new FreeMemoryTracker({ freeBytes: () => 3_000 * AGENT_MEMORY_BYTES });
    tracker.credit(AGENT_MEMORY_BYTES);
    tracker.freeBytes(0);
    tracker.credit(AGENT_MEMORY_BYTES);
    tracker.credit(-5 * AGENT_MEMORY_BYTES);
    expect(tracker.freeBytes(1)).toBe(3_000 * AGENT_MEMORY_BYTES);
  });

  it("never reports less than zero", () => {
    const { tracker } = trackerWith(AGENT_MEMORY_BYTES);

    tracker.freeBytes(0);

    expect(tracker.freeBytes(4)).toBe(0);
  });
});

describe("isMemoryShort", () => {
  it("is true only when less than the reserve is free", () => {
    expect(isMemoryShort({ freeBytes: () => MEMORY_RESERVE_BYTES - 1 })).toBe(true);
    expect(isMemoryShort({ freeBytes: () => MEMORY_RESERVE_BYTES })).toBe(false);
  });
});

describe("memoryParallelCap", () => {
  it("starts two agents when free memory holds the reserve plus two agents and a byte", () => {
    expect(
      memoryParallelCap({
        maxParallel: 3,
        openAgents: 0,
        freeBytes: MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 2 + 1,
      }),
    ).toBe(2);
  });

  it("keeps the agents already open when free memory is under the reserve", () => {
    expect(
      memoryParallelCap({
        maxParallel: 3,
        openAgents: 2,
        freeBytes: MEMORY_RESERVE_BYTES - 1,
      }),
    ).toBe(2);
  });

  it("still starts one agent when nothing is open and memory is under the reserve", () => {
    expect(
      memoryParallelCap({
        maxParallel: 3,
        openAgents: 0,
        freeBytes: MEMORY_RESERVE_BYTES - 1,
      }),
    ).toBe(1);
  });

  it("does not raise the configured limit when memory is plentiful", () => {
    expect(
      memoryParallelCap({
        maxParallel: 3,
        openAgents: 1,
        freeBytes: MEMORY_RESERVE_BYTES + AGENT_MEMORY_BYTES * 5,
      }),
    ).toBe(3);
  });
});
