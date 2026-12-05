import { describe, expect, it } from "vitest";

import { replayUsage } from "./replayQuota.js";

describe("replayUsage", () => {
  it("reports the five-hour and weekly windows with reset times from the read time", () => {
    const usage = replayUsage("replay-test", "2026-12-06T12:00:00.000Z");

    expect(usage.windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["five_hour", 12],
      ["weekly", 30],
    ]);
    expect(usage.windows.map((window) => window.resetsAt)).toEqual([
      "2026-12-06T17:00:00.000Z",
      "2026-12-13T12:00:00.000Z",
    ]);
    expect(usage.readAt).toBe("2026-12-06T12:00:00.000Z");
  });
});
