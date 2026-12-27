import { describe, expect, it } from "vitest";

import { runAtWork } from "./runAtWork.js";
import type { Run, RunStatus } from "./threadModel.js";

const runs = (...statuses: RunStatus[]) =>
  statuses.map((status, index) => ({ id: `run-${index}`, status }) as Run);

describe("runAtWork", () => {
  it("finds the run under way, also while it waits for an answer", () => {
    expect(runAtWork(runs("completed", "running"))?.id).toBe("run-1");
    expect(runAtWork(runs("failed", "waiting"))?.id).toBe("run-1");
  });

  it("does not take a queued or an ended run for one at work", () => {
    expect(runAtWork(runs("completed", "running", "queued"))?.id).toBe("run-1");
    expect(runAtWork(runs("completed", "interrupted", "queued"))).toBeUndefined();
  });
});
