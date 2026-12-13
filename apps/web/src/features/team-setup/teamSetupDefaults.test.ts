import type { TeamOptions, TeamRun } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { demoProviders } from "@/features/models/modelPicker.fixtures";

import { DEFAULT_TEAM_RULES, setupToOptions, type TeamSetup } from "./teamSetup";
import { defaultTeamSetup, initialTeamSetup } from "./teamSetupDefaults";
import { reviewWarning } from "./teamSetupReadiness";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };
const AGY = { profileId: "agy", model: "gemini-4-neon-high" };
const OPENCODE = { profileId: "opencode", model: "opencode-go/muse-ember-1.1-free" };

function setup(overrides: Partial<TeamSetup> = {}): TeamSetup {
  return {
    lead: CLAUDE,
    builders: [
      { ref: CLAUDE, strength: "heavy" },
      { ref: OPENCODE, strength: "light" },
    ],
    reviewers: [CODEX],
    rules: { ...DEFAULT_TEAM_RULES },
    ...overrides,
  };
}

describe("initialTeamSetup", () => {
  const providers = demoProviders();
  const run = (id: string, createdAt: string, lead = CLAUDE): TeamRun => {
    const template = createDemoData().shell.teamRuns[0];
    if (template === undefined) throw new Error("the demo shell has a team run");
    const options = setupToOptions(setup({ lead })) as TeamOptions;
    return { ...template, id, createdAt, options };
  };

  it("starts from the newest run's team", () => {
    const runs = [run("old", "2026-12-01T00:00:00Z", CODEX), run("new", "2026-12-12T00:00:00Z")];
    expect(initialTeamSetup({ teamRuns: runs, teamDefaults: null, providers }).lead).toEqual(
      CLAUDE,
    );
  });

  it("falls back to saved team defaults, then to the tools that are ready", () => {
    const defaults = setupToOptions(setup({ lead: AGY })) as TeamOptions;
    expect(initialTeamSetup({ teamRuns: [], teamDefaults: defaults, providers }).lead).toEqual(AGY);
    expect(initialTeamSetup({ teamRuns: [], teamDefaults: null, providers })).toEqual(
      defaultTeamSetup(providers),
    );
  });
});

describe("defaultTeamSetup", () => {
  it("leads with Claude, builds with every ready tool and gives every builder a reviewer on another tool", () => {
    const fresh = defaultTeamSetup(demoProviders());
    expect(fresh.lead).toEqual({ ...CLAUDE, effort: "high" });
    expect(fresh.builders.map(({ ref }) => ref.profileId)).toEqual([
      "claude",
      "codex",
      "agy",
      "opencode",
    ]);
    expect(fresh.builders.every(({ strength }) => strength === "standard")).toBe(true);
    expect(fresh.reviewers.map((ref) => ref.profileId)).toEqual(["codex", "claude"]);
    expect(reviewWarning(fresh, demoProviders())).toBeNull();
    expect(fresh.rules).toEqual(DEFAULT_TEAM_RULES);
  });

  it("is empty when no tool is ready", () => {
    expect(defaultTeamSetup([])).toEqual({
      lead: null,
      builders: [],
      reviewers: [],
      rules: DEFAULT_TEAM_RULES,
    });
  });
});
