import { describe, expect, it } from "vitest";

import { recordingLogger } from "@tests/support/loggers.js";

import { runGuarded } from "./guarded.js";

describe("runGuarded", () => {
  it("reports work that went well without logging", () => {
    const { logger, entries } = recordingLogger();
    let ran = false;

    expect(runGuarded(logger, "failed", {}, () => (ran = true))).toBe(true);

    expect(ran).toBe(true);
    expect(entries).toEqual([]);
  });

  it("logs an error with its context and keeps it from the caller", () => {
    const { logger, entries } = recordingLogger();
    const error = new Error("database is locked");

    const went = runGuarded(logger, "schedule could not run", { taskId: "a" }, () => {
      throw error;
    });

    expect(went).toBe(false);
    expect(entries).toEqual([
      { level: "error", message: "schedule could not run", fields: { taskId: "a", error } },
    ]);
  });
});
