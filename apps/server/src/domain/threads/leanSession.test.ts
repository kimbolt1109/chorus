import type { TeamRole } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { startsLean } from "./leanSession.js";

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
