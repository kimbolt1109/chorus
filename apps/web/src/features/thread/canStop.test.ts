import type { ThreadStatus } from "@chorus/core";
import { expect, it } from "vitest";

import { canStop } from "./canStop";

it("offers Stop while an agent works or waits for an answer, and at no other time", () => {
  const states: Record<ThreadStatus, boolean> = {
    starting: true,
    running: true,
    waiting: true,
    idle: false,
    stopped: false,
    error: false,
  };
  for (const [status, expected] of Object.entries(states)) {
    expect(canStop(status as ThreadStatus), status).toBe(expected);
  }
  expect(canStop(undefined)).toBe(false);
});
