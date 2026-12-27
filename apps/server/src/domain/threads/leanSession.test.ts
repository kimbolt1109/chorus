import type { TeamRole } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aThread } from "@tests/support/entities.js";

import { isTeamHelper, startsLean, startsLight } from "./leanSession.js";

it("counts every team role but the conductor as a helper", () => {
  const roles: TeamRole[] = ["conductor", "worker", "reviewer", "judge", "resolver", "fixer"];
  expect(roles.filter(isTeamHelper)).toEqual(roles.slice(1));
  expect([null, undefined].some(isTeamHelper)).toBe(false);
});

describe("startsLean", () => {
  it("is false for a normal thread and for the conductor", () => {
    expect(startsLean(null, true)).toBe(false);
    expect(startsLean(undefined, true)).toBe(false);
    expect(startsLean("conductor", true)).toBe(false);
  });

  it("starts every other team role lean only when the switch is on", () => {
    const roles: TeamRole[] = ["worker", "reviewer", "judge", "resolver", "fixer"];
    for (const role of roles) {
      expect(startsLean(role, true)).toBe(true);
      expect(startsLean(role, false)).toBe(false);
    }
  });
});

it("starts a thread light only when it was asked for, the tool can, and no team owns it", () => {
  const can = { lightThreads: "keepsProject" } as const;
  const team = { runId: "run-1", taskId: null, role: "conductor" } as const;
  expect(startsLight(aThread({ light: true }), can)).toBe(true);
  expect(startsLight(aThread(), can)).toBe(false);
  expect(startsLight(aThread({ light: true }), {})).toBe(false);
  expect(startsLight(aThread({ light: true, team }), can)).toBe(false);
});
