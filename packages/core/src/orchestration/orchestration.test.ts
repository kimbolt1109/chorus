import { describe, expect, it } from "vitest";

import type { ProviderEntry } from "../sync/streams.js";
import { compileGroup, describeGroup, type Group } from "./groups.js";
import { computeModelScorecard, evaluateWriteBoundary } from "./layers.js";

function makeProvider(
  id: string,
  kind: "claude" | "codex" | "acp",
  planMode: boolean,
  enabled = true,
): ProviderEntry {
  return {
    profile: {
      id,
      kind,
      label: id,
      binaryPath: null,
      enabled,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: planMode ? ["plan", "ask", "auto"] : ["auto"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: planMode,
      supportsApprovals: true,
      supportsQuestions: false,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: true,
      supportsImages: false,
      streamsCommandOutput: false,
      hasBackgroundWork: false,
      reportsQuota: false,
    },
    status: {
      profileId: id,
      installed: true,
      version: "1.0.0",
      signedIn: "yes",
      binaryPath: `/bin/${id}`,
      models: [],
      warnings: [],
      checkedAt: "2026-12-09T00:00:00.000Z",
    },
    quota: null,
  };
}

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: "balanced",
    name: "Balanced",
    members: [
      {
        id: "m-lead",
        ref: { profileId: "claude", model: "claude-opus-5-5" },
        seats: ["lead", "builder", "voice", "reviewer"],
        strength: "heavy",
        lens: null,
      },
      {
        id: "m-codex",
        ref: { profileId: "codex", model: "gpt-6.2-sol" },
        seats: ["builder", "reviewer", "voice"],
        strength: "standard",
        lens: "focus on correctness and edge cases",
      },
      {
        id: "m-opencode",
        ref: { profileId: "opencode", model: "gemini-4-hydrogen-high" },
        seats: ["builder", "voice"],
        strength: "light",
        lens: "favor simplicity",
      },
    ],
    policy: {
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      usageCutoffPercent: 85,
      requirePlanApproval: true,
      requireFinalApproval: true,
      reviewIsolation: "allow_isolated",
      budget: { maxAgentTurns: 30, maxMinutes: 45 },
    },
    advancedRouting: null,
    ...overrides,
  };
}

describe("GrokBot write boundaries & scorecard", () => {
  it("blocks every edit in read_only mode", () => {
    const violations = evaluateWriteBoundary(
      { mode: "read_only", allowedPaths: [], forbiddenPaths: [] },
      ["apps/server/src/index.ts"],
    );
    expect(violations).toEqual([{ path: "apps/server/src/index.ts", reason: "read_only" }]);
  });

  it("enforces allowedPaths and forbiddenPaths in scoped_files mode regardless of slash style", () => {
    const violations = evaluateWriteBoundary(
      {
        mode: "scoped_files",
        allowedPaths: ["apps/web/src/ui/"],
        forbiddenPaths: ["apps/web/src/ui/tokens.css"],
      },
      [
        "apps\\web\\src\\ui\\display\\ProviderBadge.tsx",
        "apps/web/src/ui/tokens.css",
        "packages/core/src/index.ts",
      ],
    );
    expect(violations).toEqual([
      { path: "apps/web/src/ui/tokens.css", reason: "forbidden" },
      { path: "packages/core/src/index.ts", reason: "outside_scope" },
    ]);
  });

  it("computes ranked model scorecards from historical verdicts", () => {
    const board = computeModelScorecard([
      { profileId: "claude", model: "opus", passedFirstTry: true, score: 92, turns: 2 },
      { profileId: "claude", model: "opus", passedFirstTry: false, score: 84, turns: 4 },
      { profileId: "agy", model: "hydrogen", passedFirstTry: true, score: 96, turns: 1 },
    ]);
    expect(board).toEqual([
      {
        profileId: "agy",
        model: "hydrogen",
        tasksCompleted: 1,
        firstPassCount: 1,
        firstPassRate: 1,
        averageScore: 96,
        totalTurns: 1,
      },
      {
        profileId: "claude",
        model: "opus",
        tasksCompleted: 2,
        firstPassCount: 1,
        firstPassRate: 0.5,
        averageScore: 88,
        totalTurns: 6,
      },
    ]);
  });
});

describe("groups", () => {
  it("compiles a group into ordered routing tiers by strength", () => {
    const options = compileGroup(makeGroup());
    expect(options.conductor).toEqual({ profileId: "claude", model: "claude-opus-5-5" });
    expect(options.routing.easy.map((r) => r.profileId)).toEqual(["opencode", "codex", "claude"]);
    expect(options.routing.medium.map((r) => r.profileId)).toEqual(["codex", "claude", "opencode"]);
    expect(options.routing.hard.map((r) => r.profileId)).toEqual(["claude", "codex"]);
    expect(options.routing.hardest.map((r) => r.profileId)).toEqual(["claude"]);
    expect(options.routing.reviewers.map((r) => r.profileId)).toEqual(["claude", "codex"]);
    expect(options.routing.judges).toEqual([options.conductor]);
  });

  it("describes readiness accurately for native_only vs allow_isolated review", () => {
    const group = makeGroup({
      members: [
        {
          id: "m1",
          ref: { profileId: "claude", model: "opus" },
          seats: ["lead", "builder", "voice"],
          strength: "heavy",
          lens: null,
        },
        {
          id: "m2",
          ref: { profileId: "opencode", model: "hydrogen" },
          seats: ["reviewer", "voice"],
          strength: "standard",
          lens: null,
        },
      ],
      policy: { ...makeGroup().policy, reviewIsolation: "native_only" },
    });

    const providers = [
      makeProvider("claude", "claude", true),
      makeProvider("opencode", "acp", false),
    ];
    const nativeOnly = describeGroup(group, providers);
    expect(nativeOnly.canRunTeam).toBe(false);
    expect(nativeOnly.teamReason).toContain("Plan mode");
    expect(nativeOnly.canRunCouncil).toBe(true);
    expect(nativeOnly.canRunFugu).toBe(true);

    const allowIsolated = describeGroup(
      { ...group, policy: { ...group.policy, reviewIsolation: "allow_isolated" } },
      providers,
    );
    expect(allowIsolated.canRunTeam).toBe(true);
    expect(allowIsolated.teamReason).toBeNull();
  });
});
