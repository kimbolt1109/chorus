import { describe, expect, it } from "vitest";

import { taskWait } from "./taskWait.js";

const NOW = new Date(2026, 11, 27, 14, 0).getTime();
const labelOf = (id: string) => (id === "claude" ? "Claude Code" : id);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();

describe("what a task waits for", () => {
  it("is an account, with the time it opens", () => {
    const parked = { profileId: "claude", until: at(27, 16), opensAt: at(27, 16) };
    const task = { parked: { ...parked, canStartAnyway: false } };
    expect(taskWait(task, labelOf, NOW)).toBe("Waits for Claude Code, opens at 16:05");
  });

  it("is a provider that does not answer, with the day when that is not today", () => {
    const outage = { profileId: "codex", nextTryAt: at(28, 3) };
    expect(taskWait({ outage } as never, labelOf, NOW)).toBe(
      "codex does not answer, next try 28 Dec, 03:05",
    );
  });

  it("is nothing while the task is worked on", () => {
    expect(taskWait({}, labelOf, NOW)).toBeNull();
  });
});
