import { describe, expect, it } from "vitest";

import { compileGroup, GroupSchema } from "./groups.js";

const LEAD = { profileId: "claude", model: "opus" };

/** A group as an earlier version of Uriel saved it. */
function storedGroup(policy: Record<string, unknown> = {}) {
  return GroupSchema.parse({
    id: "g",
    name: "Mine",
    members: [{ id: "m", ref: LEAD, seats: ["lead", "builder"], strength: "heavy" }],
    policy: { usageCutoffPercent: 85, ...policy },
    advancedRouting: null,
  });
}

describe("how much of an account a saved group may use", () => {
  it("is still the number it was saved with", () => {
    for (const policy of [{}, { usageCutoffPercent: 70 }, { usageCutoffPercent: undefined }]) {
      const group = storedGroup(policy);
      expect(group.policy).not.toHaveProperty("usageReserve");
      const options = compileGroup(group);
      expect(options.usageCutoffPercent).toBe(policy.usageCutoffPercent ?? 85);
      expect(options).not.toHaveProperty("usageReserve");
    }
  });

  it("follows the reserve only when the group was saved with it, in either way of routing", () => {
    const group = storedGroup({ usageCutoffPercent: 90, usageReserve: "auto" });
    const limit = { usageCutoffPercent: 90, usageReserve: "auto" };
    expect(compileGroup(group)).toMatchObject(limit);
    const { routing } = compileGroup(group);
    expect(compileGroup({ ...group, advancedRouting: routing })).toMatchObject(limit);
  });

  it("is the number when a later version saved a reserve that this one does not know", () => {
    expect(compileGroup(storedGroup({ usageReserve: "learned" })).usageReserve).toBeUndefined();
  });
});
