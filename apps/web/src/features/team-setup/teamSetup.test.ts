import { GroupPolicySchema, type Group, type TeamOptions } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import {
  DEFAULT_TEAM_RULES,
  setupFromGroup,
  setupFromOptions,
  setupToOptions,
  type TeamSetup,
} from "./teamSetup";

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

describe("setupToOptions", () => {
  it("routes light builders to easy work and heavy ones to the hardest, with the lead judging", () => {
    const options = setupToOptions(
      setup({ rules: { ...DEFAULT_TEAM_RULES, checkCommand: "pnpm test" } }),
    );
    expect(options).toEqual({
      conductor: CLAUDE,
      routing: {
        easy: [OPENCODE, CLAUDE],
        medium: [CLAUDE, OPENCODE],
        hard: [CLAUDE],
        hardest: [CLAUDE],
        reviewers: [CODEX],
        judges: [CLAUDE],
      },
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: "pnpm test",
      checkBeforeReview: true,
      usageCutoffPercent: 90,
      usageReserve: "auto",
    } satisfies TeamOptions);
  });

  it("has nothing to send without a lead or a builder", () => {
    expect(setupToOptions(setup({ lead: null }))).toBeNull();
    expect(setupToOptions(setup({ builders: [] }))).toBeNull();
  });
});

describe("setupFromOptions", () => {
  it("preserves separate builder and reviewer efforts for the same model across runs", () => {
    const low = { ...OPENCODE, effort: "low" } as const;
    const max = { ...OPENCODE, effort: "max" } as const;
    const original = setup({
      lead: max,
      builders: [
        { ref: max, strength: "heavy" },
        { ref: OPENCODE, strength: "standard" },
        { ref: low, strength: "light" },
      ],
      reviewers: [low, max, OPENCODE],
    });
    const options = setupToOptions(original);
    if (options === null) throw new Error("expected a complete team");
    expect(setupFromOptions(options)).toEqual(original);
  });

  it("reads back the team a compiled setup came from", () => {
    const original = setup();
    const options = setupToOptions(original);
    if (options === null) throw new Error("the setup compiles");
    expect(setupFromOptions(options)).toEqual(original);
  });

  it("reads a hand-made routing table: light when never trusted with hard work, heavy when kept for the hardest", () => {
    const demo = createDemoData().shell.teamRuns[0];
    if (demo === undefined) throw new Error("the demo shell has a team run");
    expect(setupFromOptions(demo.options)).toEqual({
      lead: CLAUDE,
      builders: [
        { ref: CLAUDE, strength: "heavy" },
        { ref: CODEX, strength: "heavy" },
        { ref: AGY, strength: "light" },
      ],
      reviewers: [CLAUDE, CODEX, AGY],
      rules: {
        maxParallel: 3,
        reviewersPerTask: 2,
        maxReviewRounds: 3,
        passScore: 80,
        usageCutoffPercent: 85,
        requirePlanApproval: true,
        requireFinalApproval: true,
        checkCommand: "pnpm run test",
        checkBeforeReview: true,
      },
    });
  });

  it("starts a new team with a reserve, and keeps the number of a run that has one", () => {
    const options = setupToOptions(setup()) as TeamOptions;
    expect(options).toMatchObject({ usageCutoffPercent: 90, usageReserve: "auto" });
    expect(setupToOptions(setupFromOptions(options))).toEqual(options);
    const stored = { ...options, usageCutoffPercent: 85, usageReserve: undefined };
    const again = setupToOptions(setupFromOptions(stored));
    expect(again?.usageCutoffPercent).toBe(85);
    expect(again?.usageReserve).toBeUndefined();
  });

  it("keeps the check before a review off when the last run had it off", () => {
    const options = setupToOptions(setup()) as TeamOptions;
    const off = setupFromOptions({ ...options, checkBeforeReview: false });
    expect(off.rules.checkBeforeReview).toBe(false);
    expect(setupToOptions(off)?.checkBeforeReview).toBe(false);
  });

  it("calls every builder standard when all tiers list the same models", () => {
    const options: TeamOptions = {
      ...(setupToOptions(setup()) as TeamOptions),
      routing: {
        easy: [CLAUDE, CODEX],
        medium: [CLAUDE, CODEX],
        hard: [CLAUDE, CODEX],
        hardest: [CLAUDE, CODEX],
        reviewers: [CODEX],
        judges: [CLAUDE],
      },
    };
    expect(setupFromOptions(options).builders).toEqual([
      { ref: CLAUDE, strength: "standard" },
      { ref: CODEX, strength: "standard" },
    ]);
  });
});

describe("setupFromGroup", () => {
  it("takes the lead, the builders with their strength and the reviewers from a suggested group", () => {
    const group: Group = {
      id: "suggested",
      name: "Suggested",
      members: [
        { id: "a", ref: CLAUDE, seats: ["lead", "builder"], strength: "heavy", lens: null },
        { id: "b", ref: OPENCODE, seats: ["builder"], strength: "light", lens: null },
        { id: "c", ref: CODEX, seats: ["reviewer", "voice"], strength: "standard", lens: null },
      ],
      policy: GroupPolicySchema.parse({ maxParallel: 2, reviewersPerTask: 1 }),
      advancedRouting: null,
    };
    expect(setupFromGroup(group)).toEqual({
      lead: CLAUDE,
      builders: [
        { ref: CLAUDE, strength: "heavy" },
        { ref: OPENCODE, strength: "light" },
      ],
      reviewers: [CODEX],
      rules: {
        ...DEFAULT_TEAM_RULES,
        maxParallel: 2,
        usageCutoffPercent: 85,
        usageReserve: undefined,
      },
    });
  });
});
