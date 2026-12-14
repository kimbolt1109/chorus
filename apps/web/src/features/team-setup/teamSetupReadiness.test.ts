import { type ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoProviders } from "@/features/models/modelPicker.fixtures";

import { DEFAULT_TEAM_RULES, type TeamSetup } from "./teamSetup";
import { reviewWarning, teamSetupBlocker, teamSummary } from "./teamSetupReadiness";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };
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

function off(id: string): ProviderEntry[] {
  return demoProviders().map((entry) =>
    entry.profile.id === id ? { ...entry, profile: { ...entry.profile, enabled: false } } : entry,
  );
}

describe("teamSetupBlocker", () => {
  const providers = demoProviders();

  it("lets a complete team start", () => {
    expect(teamSetupBlocker(setup(), providers)).toBeNull();
  });

  it("needs a lead that can run and a builder that can run", () => {
    expect(teamSetupBlocker(setup({ lead: null }), providers)).toBe("Choose a lead.");
    expect(teamSetupBlocker(setup(), off("claude"))).toBe(
      "The lead can't run: Claude is turned off.",
    );
    expect(teamSetupBlocker(setup({ builders: [] }), providers)).toBe("Add at least one builder.");
    expect(
      teamSetupBlocker(
        setup({ lead: CODEX, builders: [{ ref: CLAUDE, strength: "standard" }] }),
        off("claude"),
      ),
    ).toBe("No builder can run: Claude is turned off.");
  });
});

describe("reviewWarning", () => {
  const providers = demoProviders();

  it("stays quiet when every builder's work can be checked by another Plan-mode tool", () => {
    expect(reviewWarning(setup({ reviewers: [CODEX, CLAUDE] }), providers)).toBeNull();
    expect(
      reviewWarning(
        setup({ reviewers: [], rules: { ...DEFAULT_TEAM_RULES, reviewersPerTask: 0 } }),
        providers,
      ),
    ).toBeNull();
  });

  it("names the builders whose work no reviewer can check", () => {
    expect(
      reviewWarning(
        setup({ builders: [{ ref: CODEX, strength: "standard" }], reviewers: [CODEX] }),
        providers,
      ),
    ).toBe(
      "No reviewer can check Codex's work: a reviewer must be on another tool with Plan mode. Those tasks will wait for you.",
    );
    expect(reviewWarning(setup({ reviewers: [] }), providers)).toBe(
      "Add a reviewer, or set reviewers per task to 0 under More options. Without one, every task waits for you.",
    );
  });
});

describe("teamSummary", () => {
  it("identifies the lead's vendor and effort when models share a name", () => {
    const summary = teamSummary(setup({ lead: { ...OPENCODE, effort: "max" } }), demoProviders());
    expect(summary).toContain("OpenCode Go");
    expect(summary).toContain("muse-ember-1.1-free");
    expect(summary).toMatch(/\bmax\b/i);
  });

  it("says who leads and how many build and review", () => {
    expect(teamSummary(setup(), demoProviders())).toBe("Lead Opus 5.5 · 2 builders · 1 reviewer");
    expect(teamSummary(setup({ lead: null, builders: [], reviewers: [] }), demoProviders())).toBe(
      "No team yet",
    );
  });
});
