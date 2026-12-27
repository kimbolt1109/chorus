import type { ProviderEntry, TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { taskWait } from "./taskWaits";

const NOW = new Date(2026, 11, 27, 14, 0).getTime();
const at = (hours: number, minutes = 0): string =>
  new Date(2026, 11, 27, hours, minutes).toISOString();
const PROVIDERS = [{ profile: { id: "claude", label: "Claude" } }] as unknown as ProviderEntry[];

function task(patch: Partial<TeamTask>): TeamTask {
  return { id: "t1", status: "running", ...patch } as TeamTask;
}

describe("taskWait", () => {
  it("says which provider does not answer and when it is tried again", () => {
    const outage = { profileId: "claude", nextTryAt: at(14, 5) };
    expect(taskWait(task({ outage }), PROVIDERS, NOW)).toBe(
      "Claude does not answer. Next try at 14:05.",
    );
  });

  function parkedUntil(iso: string): TeamTask {
    const parked = { profileId: "claude", until: iso, opensAt: iso, canStartAnyway: false };
    return task({ status: "ready", parked });
  }

  it("says which account a task waits for and when that opens", () => {
    expect(taskWait(parkedUntil(at(16, 30)), PROVIDERS, NOW)).toBe(
      "Waits for Claude, which opens at 16:30. It then goes on by itself.",
    );
  });

  it("says no more about a wait that is over", () => {
    expect(taskWait(parkedUntil(at(13)), PROVIDERS, NOW)).toBeNull();
  });

  it("says nothing about a task that is simply being worked on", () => {
    expect(taskWait(task({}), PROVIDERS, NOW)).toBeNull();
  });
});
