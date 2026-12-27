import type { SchedulerInput, TeamRun } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { AGENT_MEMORY_BYTES, MEMORY_RESERVE_BYTES } from "./memoryCap.js";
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
