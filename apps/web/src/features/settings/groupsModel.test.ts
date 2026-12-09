import { GroupPolicySchema, type Group, type GroupMember, type ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  availableModelChoices,
  duplicateGroup,
  groupRulesSentence,
  memberAvailability,
  newGroup,
  presetGroup,
  strengthFor,
  toggleSeat,
  uniqueGroupName,
} from "./groupsModel";

const LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  qwen: "Qwen Code",
  hot: "Hot",
};

function provider(id: string, overrides: Partial<ProviderEntry> = {}): ProviderEntry {
  return {
    profile: {
      id,
      kind: id === "claude" ? "claude" : "codex",
      label: LABELS[id] ?? id,
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: ["plan", "ask", "full"],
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
      supportsImages: true,
      streamsCommandOutput: true,
      hasBackgroundWork: false,
      reportsQuota: true,
    },
    status: {
      profileId: id,
      installed: true,
      version: "1.0.0",
      signedIn: "yes",
      binaryPath: null,
      models: [
        {
          id: `${id}-model`,
          label: `${id} model`,
          efforts: ["low", "high"],
          defaultEffort: "high",
          quotaPool: null,
        },
      ],
      warnings: [],
      checkedAt: "2026-12-09T00:00:00.000Z",
    },
    quota: null,
    ...overrides,
  };
}

function member(overrides: Partial<GroupMember> = {}): GroupMember {
  return {
    id: "m1",
    ref: { profileId: "claude", model: "opus-5.5" },
    seats: ["builder"],
    strength: "standard",
    lens: null,
    ...overrides,
  };
}

const ids = (() => {
  let counter = 0;
  return {
    groupId: "group-new",
    memberId: () => `member-${++counter}`,
  };
})();

describe("group seats and members", () => {
  it("adds a seat in the canonical seat order", () => {
    const next = toggleSeat(member({ seats: ["voice", "builder"] }), "lead");
    expect(next.seats).toEqual(["lead", "builder", "voice"]);
  });

  it("removes a seat but never the last one", () => {
    expect(toggleSeat(member({ seats: ["lead", "builder"] }), "lead").seats).toEqual(["builder"]);
    const lone = member({ seats: ["builder"] });
    expect(toggleSeat(lone, "builder")).toBe(lone);
  });

  it("says why a member cannot run, in the order the router checks it", () => {
    const cutoff = 85;
    const providers = [
      provider("claude"),
      provider("codex", {
        status: { ...provider("codex").status!, installed: false },
      }),
      provider("agy", { profile: { ...provider("agy").profile, enabled: false } }),
      provider("qwen", { status: { ...provider("qwen").status!, signedIn: "no" } }),
      provider("hot", {
        quota: {
          profileId: "hot",
          windows: [{ id: "w", label: "5h", usedPercent: 91, resetsAt: null, pool: null }],
          readAt: "2026-12-09T00:00:00.000Z",
          source: "cli-call",
        },
      }),
    ];
    const reasonFor = (profileId: string) =>
      memberAvailability(member({ ref: { profileId, model: "m" } }), providers, cutoff);
    expect(reasonFor("claude")).toBeNull();
    expect(reasonFor("codex")).toBe("Codex is not installed");
    expect(reasonFor("agy")).toBe("Antigravity is turned off");
    expect(reasonFor("qwen")).toBe("Qwen Code is not signed in");
    expect(reasonFor("hot")).toBe("Hot is over its 85% cutoff");
    expect(reasonFor("gone")).toBe("Its provider is not set up");
  });
});

describe("group rules and readiness text", () => {
  it("states the Balanced rules in the words the prototype uses", () => {
    const policy = GroupPolicySchema.parse({
      maxParallel: 3,
      reviewersPerTask: 1,
      maxReviewRounds: 3,
      passScore: 80,
      usageCutoffPercent: 85,
    });
    expect(groupRulesSentence(policy)).toBe(
      "Up to 3 agents at a time, 1 reviewer per task, up to 3 review rounds, passing score 80. Tasks move to another model at 85% of a limit. You approve the plan and the result.",
    );
  });

  it("names only the approvals that are on", () => {
    const policy = GroupPolicySchema.parse({ requirePlanApproval: false });
    expect(groupRulesSentence(policy)).toContain("You approve the result.");
    expect(groupRulesSentence(policy)).not.toContain("plan");
  });
});

describe("building groups", () => {
  const choices = availableModelChoices([
    provider("claude"),
    provider("codex"),
    provider("gone", { profile: { ...provider("gone").profile, enabled: false } }),
  ]);

  it("offers one usable model per enabled provider", () => {
    expect(choices.map((choice) => choice.ref)).toEqual([
      { profileId: "claude", model: "claude-model", effort: "high" },
      { profileId: "codex", model: "codex-model", effort: "high" },
    ]);
  });

  it("builds Economy with light builders and one reviewer", () => {
    const group = presetGroup("economy", choices, ids, "Economy");
    expect(group?.policy.reviewersPerTask).toBe(1);
    expect(group?.members[0]?.strength).toBe("standard");
    expect(group?.members[1]?.strength).toBe("light");
    expect(group?.members[1]?.seats).toContain("reviewer");
  });

  it("builds Thorough with a heavy lead and two reviewers", () => {
    const group = presetGroup("thorough", choices, ids, "Thorough");
    expect(group?.members[0]?.strength).toBe("heavy");
    expect(group?.policy.reviewersPerTask).toBe(2);
    expect(group?.members.every((entry) => entry.seats.length >= 1)).toBe(true);
  });

  it("returns nothing when no model is usable", () => {
    expect(newGroup([], ids, "New group")).toBeNull();
    expect(presetGroup("economy", [], ids, "Economy")).toBeNull();
  });

  it("gives a duplicate fresh ids and a new name", () => {
    const source = newGroup(choices, ids, "Balanced") as Group;
    const copy = duplicateGroup(
      source,
      { groupId: "group-copy", memberId: () => "copy-m" },
      "Balanced copy",
    );
    expect(copy.id).toBe("group-copy");
    expect(copy.name).toBe("Balanced copy");
    expect(copy.members.map((entry) => entry.id)).toEqual(["copy-m", "copy-m"]);
  });

  it("numbers a name that is already taken", () => {
    const group = newGroup(choices, ids, "Balanced") as Group;
    expect(uniqueGroupName([group], "Balanced")).toBe("Balanced 2");
    expect(uniqueGroupName([group], "Economy")).toBe("Economy");
  });

  it("reads a model's strength from the default group", () => {
    const group = presetGroup("economy", choices, ids, "Economy") as Group;
    expect(strengthFor(group, { profileId: "codex", model: "codex-model" })).toBe("light");
    expect(strengthFor(group, { profileId: "agy", model: "x" })).toBeNull();
    expect(strengthFor(undefined, { profileId: "codex", model: "codex-model" })).toBeNull();
  });
});
