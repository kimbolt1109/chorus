import { describe, expect, it } from "vitest";

import { attemptRecord, sideRecord } from "./experiment.fixtures.js";
import { moveAfterError } from "./outsidePauses.js";

const broken = sideRecord({ ended: "failed", outsideError: "503 overloaded", solved: false });
const spent = sideRecord({ ended: "failed", outsideError: "limit", quotaSpent: true });
const fine = attemptRecord(1);
const spoiled = attemptRecord(1, { status: "void", one: null, team: broken });

describe("the next move after an attempt", () => {
  it("is to go on when no error came from outside", () => {
    expect(moveAfterError([])).toEqual({ kind: "go_on" });
    expect(moveAfterError([spoiled, fine])).toEqual({ kind: "go_on" });
  });

  it("is to wait after one outside error, on either side", () => {
    expect(moveAfterError([fine, spoiled])).toEqual({ kind: "wait", error: "503 overloaded" });
    const one = attemptRecord(1, { status: "void", team: null, one: broken });
    expect(moveAfterError([one])).toEqual({ kind: "wait", error: "503 overloaded" });
  });

  it("is to stop when an outside error comes back, before the third is held against a side", () => {
    expect(moveAfterError([spoiled, spoiled]).kind).toBe("stop");
    const counted = attemptRecord(1, { team: broken });
    expect(moveAfterError([spoiled, spoiled, counted]).kind).toBe("stop");
    expect(moveAfterError([counted, attemptRecord(2, { status: "void", team: broken })]).kind).toBe(
      "stop",
    );
  });

  it("is to stop at once when a quota is used up", () => {
    const limited = attemptRecord(1, { status: "void", team: spent });
    expect(moveAfterError([fine, limited])).toEqual({ kind: "stop", error: "limit" });
  });

  it("looks past a pair that the owner stopped", () => {
    const stopped = attemptRecord(1, { status: "stopped", team: null });
    expect(moveAfterError([spoiled, stopped, spoiled]).kind).toBe("stop");
    expect(moveAfterError([spoiled, fine, stopped])).toEqual({ kind: "go_on" });
  });
});
