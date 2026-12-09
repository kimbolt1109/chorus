import { describe, expect, it } from "vitest";

import { TimerDraftSchema, TimerTriggerSchema } from "./timerContract.js";

describe("timer contract", () => {
  it.each(["00:00", "03:00", "23:59"])("accepts the clock time %s", (time) => {
    expect(TimerTriggerSchema.safeParse({ type: "at", time }).success).toBe(true);
  });

  it.each(["24:00", "3:00", "12:60", "noon"])("rejects the clock time %s", (time) => {
    expect(TimerTriggerSchema.safeParse({ type: "at", time }).success).toBe(false);
  });

  it("accepts a delay between one second and seven days", () => {
    expect(TimerTriggerSchema.safeParse({ type: "in", delayMs: 1_500_000 }).success).toBe(true);
    expect(TimerTriggerSchema.safeParse({ type: "in", delayMs: 999 }).success).toBe(false);
    expect(TimerTriggerSchema.safeParse({ type: "in", delayMs: 604_800_001 }).success).toBe(false);
  });

  it("accepts a limit-reset trigger for a profile", () => {
    expect(TimerTriggerSchema.parse({ type: "limit_reset", profileId: "claude" })).toEqual({
      type: "limit_reset",
      profileId: "claude",
    });
  });

  it("needs a message and at least one target", () => {
    const trigger = { type: "in", delayMs: 60_000 };
    expect(TimerDraftSchema.safeParse({ message: "go", targets: ["t1"], trigger }).success).toBe(
      true,
    );
    expect(TimerDraftSchema.safeParse({ message: "", targets: ["t1"], trigger }).success).toBe(
      false,
    );
    expect(TimerDraftSchema.safeParse({ message: "go", targets: [], trigger }).success).toBe(false);
  });
});
