import { describe, expect, it } from "vitest";

import { describeLightThread, lightModeOf } from "./lightThreads.js";

describe("light threads", () => {
  it("are offered where the provider has such a mode", () => {
    expect(lightModeOf({ team: null }, { lightThreads: "keepsProject" })).toBe("keepsProject");
    expect(lightModeOf({ team: null }, {})).toBeUndefined();
    expect(lightModeOf({ team: null }, undefined)).toBeUndefined();
  });

  it("are not offered to a team's threads, whose role decides", () => {
    const team = { runId: "run-1", role: "builder", taskId: "task-1" } as const;
    expect(lightModeOf({ team }, { lightThreads: "keepsProject" })).toBeUndefined();
  });

  it("say what is left out, and what that saves", () => {
    const keeps = describeLightThread("keepsProject");
    expect(keeps).toContain("your own hooks, plugins, skills and MCP servers");
    expect(keeps).toContain("the project's stay");
    expect(keeps).toContain("Saves little unless");

    const leaves = describeLightThread("leavesProjectOut");
    expect(leaves).toContain("yours and the project's");
    expect(leaves).toContain("memory and input tokens");
  });
});
