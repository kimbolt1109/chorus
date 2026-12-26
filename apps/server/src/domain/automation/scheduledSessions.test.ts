import type { RunStatus } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { ScheduledSessions } from "./scheduledSessions.js";

function sessions(limit = 2): { sessions: ScheduledSessions; runs: Map<string, RunStatus> } {
  const runs = new Map<string, RunStatus>();
  return {
    runs,
    sessions: new ScheduledSessions({
      runStatus: (runId) => runs.get(runId) ?? null,
      limitFor: () => limit,
    }),
  };
}

describe("ScheduledSessions", () => {
  it("counts a delivery before its prompt is sent and until its run ends", () => {
    const { sessions: ledger, runs } = sessions(1);
    const session = ledger.begin("task", "claude", null);
    expect(ledger.isTaskOpen("task")).toBe(true);
    expect(ledger.limitReached("claude", null)).toBe(1);

    runs.set("run", "waiting");
    session.runId = "run";
    expect(ledger.isTaskOpen("task")).toBe(true);

    runs.set("run", "completed");
    expect(ledger.isTaskOpen("task")).toBe(false);
    expect(ledger.limitReached("claude", null)).toBeNull();
  });

  it("forgets a delivery that failed and a run that was deleted", () => {
    const { sessions: ledger } = sessions();
    ledger.drop(ledger.begin("failed", "claude", null));
    ledger.begin("deleted", "claude", null).runId = "gone";

    expect(ledger.isTaskOpen("failed")).toBe(false);
    expect(ledger.isTaskOpen("deleted")).toBe(false);
  });

  it("counts two deliveries into one thread as one session", () => {
    const { sessions: ledger } = sessions(2);
    ledger.begin("a", "claude", "shared");
    ledger.begin("b", "claude", "shared");
    expect(ledger.limitReached("claude", null)).toBeNull();

    ledger.begin("c", "claude", "other");
    expect(ledger.limitReached("claude", null)).toBe(2);
    expect(ledger.limitReached("claude", "shared")).toBeNull();
    expect(ledger.limitReached("codex", null)).toBeNull();
  });
});
