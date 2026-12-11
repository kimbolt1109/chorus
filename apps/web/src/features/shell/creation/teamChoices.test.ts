import {
  compileGroup,
  DEFAULT_PREFERENCES,
  GroupPolicySchema,
  type Group,
  type Preferences,
  type ProviderEntry,
  type TeamOptions,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { initialTeamChoice, teamChoices, teamOptionsFor } from "./teamChoices";

const CLAUDE = { profileId: "claude", model: "opus-5.5" };
const CODEX = { profileId: "codex", model: "gpt-6.2-sol" };

function provider(id: string): ProviderEntry {
  return {
    profile: {
      id,
      kind: "claude",
      label: id,
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["plan", "ask"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: true,
      supportsApprovals: true,
      supportsQuestions: true,
      supportsSystemPromptAppend: true,
      supportsMcpInjection: true,
      supportsImages: false,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: true,
    },
    status: null,
    quota: null,
  };
}

const PROVIDERS = [provider("claude"), provider("codex")];

function group(id: string, name: string, leadProfileId: string): Group {
  return {
    id,
    name,
    members: [
      {
        id: `${id}-lead`,
        ref: { profileId: leadProfileId, model: "opus-5.5" },
        seats: ["lead", "builder"],
        strength: "standard",
        lens: null,
      },
      {
        id: `${id}-reviewer`,
        ref: CODEX,
        seats: ["reviewer"],
        strength: "standard",
        lens: null,
      },
    ],
    policy: GroupPolicySchema.parse({}),
    advancedRouting: null,
  };
}

const RUNNABLE = group("g1", "Mine", "claude");
const OTHER = group("g2", "Other", "claude");
const BROKEN = group("g3", "Broken", "ghost");

function preferences(overrides: Partial<Preferences> = {}): Preferences {
  return { ...DEFAULT_PREFERENCES, ...overrides };
}

const DEFAULTS: TeamOptions = {
  conductor: CLAUDE,
  routing: {
    easy: [CLAUDE],
    medium: [CLAUDE],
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
  checkCommand: "pnpm run test",
  usageCutoffPercent: 85,
};

describe("teamChoices", () => {
  it("lists the default group first, the others in saved order, then Team defaults", () => {
    const choices = teamChoices(
      preferences({ groups: [OTHER, RUNNABLE], defaultGroupId: "g1" }),
      PROVIDERS,
    );
    expect(choices.map((choice) => choice.label)).toEqual(["Mine", "Other", "Team defaults"]);
    expect(choices.map((choice) => choice.id)).toEqual(["g1", "g2", "team-defaults"]);
    expect(choices[2]?.group).toBeNull();
    expect(choices[2]?.reason).toBeNull();
  });

  it("carries the reason a group cannot run a team", () => {
    const choices = teamChoices(preferences({ groups: [BROKEN, RUNNABLE] }), PROVIDERS);
    expect(choices.map((choice) => [choice.label, choice.reason])).toEqual([
      ["Broken", "Needs an available lead model."],
      ["Mine", null],
      ["Team defaults", null],
    ]);
  });

  it("starts on the first runnable group, skipping a default group that cannot run", () => {
    const choices = teamChoices(
      preferences({ groups: [BROKEN, RUNNABLE], defaultGroupId: "g3" }),
      PROVIDERS,
    );
    expect(initialTeamChoice(choices).id).toBe("g1");
  });

  it("falls back to Team defaults when no group can run", () => {
    const choices = teamChoices(preferences({ groups: [BROKEN] }), PROVIDERS);
    expect(initialTeamChoice(choices).group).toBeNull();
    expect(initialTeamChoice(choices).label).toBe("Team defaults");
  });

  it("compiles a group choice and keeps the defaults check command", () => {
    const choices = teamChoices(preferences({ groups: [RUNNABLE] }), PROVIDERS);
    const choice = choices[0];
    if (choice === undefined) throw new Error("expected a group choice");
    expect(teamOptionsFor(choice, DEFAULTS)).toEqual({
      ...compileGroup(RUNNABLE),
      checkCommand: "pnpm run test",
    });
  });

  it("returns the defaults unchanged for the Team defaults choice", () => {
    const choices = teamChoices(preferences(), PROVIDERS);
    const choice = choices[0];
    if (choice === undefined) throw new Error("expected the defaults choice");
    expect(teamOptionsFor(choice, DEFAULTS)).toBe(DEFAULTS);
  });
});
