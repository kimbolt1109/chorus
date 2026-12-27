import type { TurnItem } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type { ThreadRuntime } from "./threadSessionRunner.js";
import type { ActiveTurn } from "./threadTurnEvents.js";
import { keepWithItsRun } from "./unattendedTurns.js";

const command = (status: TurnItem["status"]): TurnItem => ({
  id: "job",
  type: "command",
  status,
  command: "npm test",
  outputTruncated: false,
});

describe("keepWithItsRun", () => {
  // When its session ends, every run it still remembers is read and settled.
  it("remembers the run of a command only for as long as the command runs", () => {
    const push = vi.fn();
    const itemRuns = new Map<string, string>();
    const runtime = { itemRuns, paragraphBuffer: { push } } as unknown as ThreadRuntime;
    const turn = (runId: string) =>
      ({ runId, session: { capabilities: { hasBackgroundWork: true } } }) as unknown as ActiveTurn;

    expect(keepWithItsRun(runtime, turn("run-1"), command("running"))).toBe(false);
    expect([...itemRuns]).toEqual([["job", "run-1"]]);
    expect(keepWithItsRun(runtime, turn("run-1"), command("completed"))).toBe(false);
    expect([...itemRuns]).toEqual([]);

    keepWithItsRun(runtime, turn("run-2"), command("running"));
    expect(keepWithItsRun(runtime, null, command("completed"))).toBe(true);
    expect(push).toHaveBeenCalledExactlyOnceWith("run-2", command("completed"));
    expect([...itemRuns]).toEqual([]);
  });
});
