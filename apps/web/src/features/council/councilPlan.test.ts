import type { Group } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoCouncilGroups } from "@/features/demo/demoCouncil";
import { createDemoData } from "@/features/demo/demoData";

import { groupSummary, limitRows, planSeats, readinessFor, turnsByProfile } from "./councilPlan";

const { providers } = createDemoData().shell;

function group(id: string): Group {
  const found = demoCouncilGroups().find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No demo group ${id}`);
  return found;
}

describe("planSeats", () => {
  it("fills the seats the way the server does", () => {
    const plan = planSeats(group("balanced"), "fugu");
    expect(plan?.chair.profileId).toBe("claude");
    expect(plan?.voices.map((voice) => voice.profileId)).toEqual(["claude", "codex", "agy"]);
    expect(plan?.thinker?.profileId).toBe("claude");
    expect(plan?.verifier?.profileId).toBe("opencode");
  });

  it("prefers a verifier from another tool than the chair", () => {
    expect(planSeats(group("thorough"), "fugu")?.verifier?.profileId).toBe("codex");
  });

  it("has no thinker or verifier outside Fugu, and two voices in a debate", () => {
    const plan = planSeats(group("balanced"), "debate");
    expect(plan?.voices).toHaveLength(2);
    expect(plan?.thinker).toBeNull();
    expect(plan?.verifier).toBeNull();
  });

  it("cannot seat a group with fewer than two voices", () => {
    expect(planSeats(group("economy"), "council")).toBeNull();
  });
});

describe("turns", () => {
  it("counts one pass of Fugu per tool", () => {
    const plan = planSeats(group("balanced"), "fugu");
    if (plan === null) throw new Error("No plan");
    expect(Object.fromEntries(turnsByProfile(plan, "fugu"))).toEqual({
      claude: 4,
      codex: 2,
      agy: 2,
      opencode: 1,
    });
  });

  it("counts one answer per voice in a quick poll", () => {
    const plan = planSeats(group("balanced"), "quick_poll");
    if (plan === null) throw new Error("No plan");
    expect(Object.fromEntries(turnsByProfile(plan, "quick_poll"))).toEqual({
      claude: 2,
      codex: 1,
      agy: 1,
    });
  });

  it("pairs each tool with its limit, and none where the tool reports no limit", () => {
    const plan = planSeats(group("balanced"), "fugu");
    if (plan === null) throw new Error("No plan");
    expect(limitRows(plan, "fugu", providers)).toEqual([
      { profileId: "claude", label: "Claude", turns: 4, percent: 62 },
      { profileId: "codex", label: "Codex", turns: 2, percent: 31 },
      { profileId: "agy", label: "Antigravity", turns: 2, percent: 84 },
      { profileId: "opencode", label: "OpenCode", turns: 1, percent: null },
    ]);
  });
});

describe("readiness and summary", () => {
  it("is ready when a chair and two voices are available", () => {
    expect(readinessFor(group("balanced"), "fugu", providers)).toEqual({
      ready: true,
      reason: null,
    });
  });

  it("says why a group cannot run", () => {
    expect(readinessFor(group("economy"), "council", providers)).toEqual({
      ready: false,
      reason: "Needs at least two available voice models.",
    });
  });

  it("summarises the chair, the voices and the verifier", () => {
    expect(groupSummary(group("balanced"), "fugu", providers)).toBe(
      "Chair Claude Opus 5.5 · 3 voices · verifier DeepSeek V4.1 Flash",
    );
    expect(groupSummary(group("balanced"), "council", providers)).toBe(
      "Chair Claude Opus 5.5 · 3 voices",
    );
  });
});
