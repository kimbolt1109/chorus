import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_BYTES,
  MEMORY_RESERVE_BYTES,
  memoryParallelCap,
} from "./memoryCap.js";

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
