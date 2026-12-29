import { describe, expect, it } from "vitest";

import type { Effort, ModelInfo } from "../provider/models.js";
import type { ProviderGroup, QuotaWindow } from "../provider/profiles.js";
import type { ProviderEntry } from "../sync/streams.js";
import { GroupSchema, type Group } from "./groups.js";
import type { ModelScorecardEntry } from "./layers.js";
import { inferStrength, recommendGroup } from "./recommendGroup.js";

const ALL_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

function model(id: string, efforts: Effort[] = [], group?: string): ModelInfo {
  return { id, label: id, efforts, quotaPool: null, ...(group === undefined ? {} : { group }) };
}

interface EntrySpec {
  id: string;
  label: string;
  models: ModelInfo[];
  plan?: boolean;
  groups?: ProviderGroup[];
  signedIn?: "yes" | "no" | "unknown";
  installed?: boolean;
  enabled?: boolean;
  checked?: boolean;
  /** The tool's last quota reading; omitted means it never reported one. */
  windows?: QuotaWindow[];
}

function window(label: string, usedPercent: number, pool: string | null = null): QuotaWindow {
  return { id: label.toLowerCase(), label, usedPercent, resetsAt: null, pool };
}

function pooled(id: string, quotaPool: string): ModelInfo {
  return { ...model(id), quotaPool };
}

function entry(spec: EntrySpec): ProviderEntry {
  return {
    profile: {
      id: spec.id,
      kind: "claude",
      label: spec.label,
      binaryPath: null,
      enabled: spec.enabled ?? true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    capabilities: {
      permissionModes: spec.plan === true ? ["plan", "auto"] : ["auto"],
      supportsInterrupt: true,
      supportsResume: true,
      supportsFork: false,
      supportsSteer: false,
      supportsModelSwitch: true,
      supportsModeSwitch: false,
      supportsApprovals: true,
      supportsQuestions: false,
      supportsSystemPromptAppend: false,
      supportsMcpInjection: false,
      supportsImages: false,
      streamsCommandOutput: false,
      hasBackgroundWork: false,
      reportsQuota: false,
    },
    status:
      spec.checked === false
        ? null
        : {
            profileId: spec.id,
            installed: spec.installed ?? true,
            version: "1.0.0",
            signedIn: spec.signedIn ?? "yes",
            binaryPath: null,
            models: spec.models,
            warnings: [],
            checkedAt: "2026-12-09T00:00:00.000Z",
            ...(spec.groups === undefined ? {} : { groups: spec.groups }),
          },
    quota:
      spec.windows === undefined
        ? null
        : {
            profileId: spec.id,
            windows: spec.windows,
            readAt: "2026-12-09T00:00:00.000Z",
            source: "cli-call",
          },
  };
}

const claude = (windows?: QuotaWindow[]): ProviderEntry =>
  entry({
    id: "claude",
    label: "Claude Code",
    plan: true,
    models: [
      model("claude-opus-5-5", ALL_EFFORTS),
      model("claude-sonnet-5-5", ALL_EFFORTS),
      model("claude-haiku-5-5"),
    ],
    windows,
  });

const codex = (windows?: QuotaWindow[]): ProviderEntry =>
  entry({
    id: "codex",
    label: "Codex",
    plan: true,
    models: [model("gpt-6.2-sol", ALL_EFFORTS), model("gpt-6.2-mini", ["low", "medium"])],
    windows,
  });

const antigravity = (windows?: QuotaWindow[]): ProviderEntry =>
  entry({
    id: "agy",
    label: "Antigravity",
    models: [model("gemini-4-pro")],
    windows,
  });

function scored(profileId: string, modelId: string, averageScore: number, tasks: number) {
  const row: ModelScorecardEntry = {
    profileId,
    model: modelId,
    tasksCompleted: tasks,
    firstPassCount: tasks,
    firstPassRate: 1,
    averageScore,
    totalTurns: tasks,
  };
  return row;
}

function groupOf(result: ReturnType<typeof recommendGroup>): Group {
  if (result.group === null) throw new Error(`no group: ${result.notes.join(" | ")}`);
  return result.group;
}

function seatsOf(group: Group, profileId: string, modelId: string): readonly string[] {
  return (
    group.members.find((m) => m.ref.profileId === profileId && m.ref.model === modelId)?.seats ?? []
  );
}

describe("recommendGroup", () => {
  it("leads with the strongest connected model and reviews on another provider with Plan mode", () => {
    const result = recommendGroup({ providers: [claude(), codex()] });
    const group = groupOf(result);

    expect(GroupSchema.safeParse(group).success).toBe(true);
    expect(seatsOf(group, "claude", "claude-opus-5-5")).toEqual(["lead", "builder", "voice"]);
    expect(group.members.find((m) => m.ref.model === "claude-opus-5-5")?.ref.effort).toBe("high");
    expect(seatsOf(group, "codex", "gpt-6.2-sol")).toEqual(
      expect.arrayContaining(["builder", "reviewer", "judge", "voice"]),
    );
    expect(seatsOf(group, "codex", "gpt-6.2-mini")).toEqual(["builder"]);
    expect(group.policy.reviewersPerTask).toBe(1);
    expect(group.policy.reviewIsolation).toBe("native_only");
    expect(result.notes.some((note) => note.startsWith("Reviewer:"))).toBe(true);
  });

  it("leaves some of each account to its owner in the new group", () => {
    const { policy } = groupOf(recommendGroup({ providers: [claude(), codex()] }));
    expect(policy).toMatchObject({ usageCutoffPercent: 90, usageReserve: "auto" });
  });

  it("suggests no reviewer when only one provider is connected, and says what is missing", () => {
    const result = recommendGroup({ providers: [claude()] });
    const group = groupOf(result);

    expect(group.members.some((m) => m.seats.includes("reviewer"))).toBe(false);
    expect(group.policy.reviewersPerTask).toBe(0);
    expect(seatsOf(group, "claude", "claude-haiku-5-5")).toEqual(["builder"]);
    expect(result.notes).toContain(
      "Connect a second provider so a different model can review the work.",
    );
    expect(result.notes).toContain("A council needs at least two voices from different providers.");
  });

  it("never uses a model from an OpenCode vendor that is not connected", () => {
    const opencode = entry({
      id: "opencode",
      label: "OpenCode",
      groups: [
        { id: "opencode-go", label: "OpenCode Go", connected: true },
        { id: "openrouter", label: "OpenRouter", connected: false },
      ],
      models: [
        model("openrouter/mega-pro", [], "openrouter"),
        model("opencode-go/muse-ember-1.1-free", [], "opencode-go"),
      ],
    });
    const result = recommendGroup({ providers: [claude(), opencode] });
    const group = groupOf(result);

    expect(group.members.some((m) => m.ref.model.startsWith("openrouter/"))).toBe(false);
    expect(seatsOf(group, "opencode", "opencode-go/muse-ember-1.1-free")).toContain("builder");
    expect(
      result.notes.some(
        (note) => note.includes("vendors not connected") && note.includes("openrouter"),
      ),
    ).toBe(true);
  });

  it("keeps a reviewer without Plan mode read-only by isolation, and says so", () => {
    const opencode = entry({
      id: "opencode",
      label: "OpenCode",
      models: [model("opencode-go/muse-ember-1.1-free")],
    });
    const result = recommendGroup({ providers: [claude(), opencode] });
    const group = groupOf(result);

    expect(seatsOf(group, "opencode", "opencode-go/muse-ember-1.1-free")).toContain("reviewer");
    expect(group.policy.reviewIsolation).toBe("allow_isolated");
    expect(result.notes.some((note) => note.includes("isolated copy"))).toBe(true);
  });

  it("prefers a reviewer with native Plan mode over one without", () => {
    const agy = entry({ id: "agy", label: "Antigravity", models: [model("gemini-4-pro")] });
    const result = recommendGroup({ providers: [claude(), agy, codex()] });
    const group = groupOf(result);

    expect(seatsOf(group, "codex", "gpt-6.2-sol")).toContain("reviewer");
    expect(seatsOf(group, "agy", "gemini-4-pro")).not.toContain("reviewer");
    expect(group.policy.reviewIsolation).toBe("native_only");
  });

  it("keeps the reviewer's provider from also supplying the second builder when a third exists", () => {
    const agy = entry({ id: "agy", label: "Antigravity", models: [model("gemini-4-neon-high")] });
    const group = groupOf(recommendGroup({ providers: [claude(), codex(), agy] }));

    expect(seatsOf(group, "codex", "gpt-6.2-sol")).toContain("reviewer");
    expect(seatsOf(group, "codex", "gpt-6.2-sol")).not.toContain("builder");
    expect(seatsOf(group, "agy", "gemini-4-neon-high")).toContain("builder");
  });

  it("leads with a signed-in tool that can review read-only when nothing else separates them", () => {
    const agy = entry({
      id: "agy",
      label: "Antigravity",
      signedIn: "unknown",
      models: [model("gemini-pro-orchestrator-neon")],
    });
    const group = groupOf(recommendGroup({ providers: [agy, claude()] }));

    expect(seatsOf(group, "claude", "claude-opus-5-5")).toContain("lead");
    expect(seatsOf(group, "agy", "gemini-pro-orchestrator-neon")).not.toContain("lead");
  });

  it("puts the provider with the better track record in the lead seat", () => {
    const result = recommendGroup({
      providers: [claude(), codex()],
      scorecard: [
        scored("codex", "gpt-6.2-sol", 95, 5),
        scored("claude", "claude-opus-5-5", 80, 5),
      ],
    });
    const group = groupOf(result);

    expect(seatsOf(group, "codex", "gpt-6.2-sol")).toContain("lead");
    expect(result.notes.some((note) => note.includes("scores 95"))).toBe(true);
  });

  it("ignores a score from fewer than three finished tasks", () => {
    const result = recommendGroup({
      providers: [claude(), codex()],
      scorecard: [scored("codex", "gpt-6.2-sol", 99, 2)],
    });

    expect(seatsOf(groupOf(result), "claude", "claude-opus-5-5")).toContain("lead");
  });

  describe("between two models of the same tier on one tool", () => {
    const twoHeavy = entry({
      id: "claude",
      label: "Claude Code",
      plan: true,
      models: [model("claude-opus-5-5", ALL_EFFORTS), model("claude-fable-5-1", ALL_EFFORTS)],
    });
    const leadWith = (...scorecard: ModelScorecardEntry[]) =>
      groupOf(recommendGroup({ providers: [twoHeavy], scorecard })).members.find((member) =>
        member.seats.includes("lead"),
      )?.ref.model;

    it("takes an untested model over one that keeps failing its reviews", () => {
      expect(leadWith(scored("claude", "claude-opus-5-5", 20, 3))).toBe("claude-fable-5-1");
      expect(leadWith(scored("claude", "claude-fable-5-1", 20, 3))).toBe("claude-opus-5-5");
    });

    it("takes a model with a good record over an untested one", () => {
      expect(leadWith(scored("claude", "claude-fable-5-1", 95, 5))).toBe("claude-fable-5-1");
    });

    it.each([
      ["below it by 1", "claude-opus-5-5", 79, "claude-fable-5-1"],
      ["above it by 1", "claude-fable-5-1", 81, "claude-fable-5-1"],
      ["equal, first in the list", "claude-opus-5-5", 80, "claude-opus-5-5"],
      ["equal, last in the list", "claude-fable-5-1", 80, "claude-opus-5-5"],
    ])("counts an untested model as 80: a score %s", (_what, tested, score, lead) => {
      expect(leadWith(scored("claude", tested, score, 5))).toBe(lead);
    });

    it("keeps the tool's own order when a score has too few tasks behind it", () => {
      expect(leadWith(scored("claude", "claude-fable-5-1", 99, 2))).toBe("claude-opus-5-5");
      expect(leadWith(scored("claude", "claude-opus-5-5", 5, 2))).toBe("claude-opus-5-5");
    });
  });

  it("does not let a light model's score decide which tool leads", () => {
    const group = groupOf(
      recommendGroup({
        providers: [claude(), codex()],
        scorecard: [
          scored("claude", "claude-opus-5-5", 85, 5),
          scored("codex", "gpt-6.2-sol", 70, 5),
          scored("codex", "gpt-6.2-mini", 99, 5),
        ],
      }),
    );

    expect(seatsOf(group, "claude", "claude-opus-5-5")).toContain("lead");
  });

  it("calls the lead the strongest only when it has been scored here", () => {
    const leadNote = (scorecard: ModelScorecardEntry[]) =>
      recommendGroup({ providers: [claude(), codex()], scorecard }).notes.find((note) =>
        note.startsWith("Lead and builder:"),
      );

    expect(leadNote([])).toBe(
      "Lead and builder: claude-opus-5-5 on Claude Code, not yet scored here.",
    );
    expect(leadNote([scored("claude", "claude-opus-5-5", 99, 2)])).toContain("not yet scored here");
    expect(leadNote([scored("claude", "claude-opus-5-5", 90, 5)])).toBe(
      "Lead and builder: claude-opus-5-5 on Claude Code, scores 90 on past tasks, the strongest connected model.",
    );
  });

  it("skips signed-out, missing and still-checking providers and says why", () => {
    const result = recommendGroup({
      providers: [
        entry({
          id: "claude",
          label: "Claude Code",
          models: [model("claude-opus-5-5")],
          signedIn: "no",
        }),
        entry({ id: "codex", label: "Codex", models: [model("gpt-6.2-sol")], installed: false }),
        entry({ id: "agy", label: "Antigravity", models: [], checked: false }),
        entry({ id: "hermes", label: "Hermes", models: [model("hermes-4")], enabled: false }),
        entry({ id: "qwen", label: "Qwen Code", models: [model("qwen3.7-max")] }),
      ],
    });

    expect(seatsOf(groupOf(result), "qwen", "qwen3.7-max")).toContain("lead");
    expect(result.notes).toEqual(
      expect.arrayContaining([
        "Claude Code is signed out.",
        "Codex is not installed.",
        "Antigravity is still being checked.",
      ]),
    );
    expect(result.notes.some((note) => note.includes("Hermes"))).toBe(false);
  });

  it("returns no group when nothing connected lists a model", () => {
    const result = recommendGroup({
      providers: [entry({ id: "claude", label: "Claude Code", models: [], checked: false })],
    });

    expect(result.group).toBeNull();
    expect(result.notes).toContain("No connected provider lists a model yet.");
  });

  it("does not pick an embedding model as a chat model", () => {
    const result = recommendGroup({
      providers: [
        entry({
          id: "opencode",
          label: "OpenCode",
          models: [model("openai/text-embedding-3-large"), model("openai/chat-standard")],
        }),
      ],
    });

    expect(groupOf(result).members.map((m) => m.ref.model)).toEqual(["openai/chat-standard"]);
  });
});

describe("recommendGroup and usage limits", () => {
  const EVERY_TOOL_SPENT =
    "Every connected tool is at its usage limit, so the team will wait for a reset.";

  it("leaves a tool out of every seat while its window is at the limit, and says so", () => {
    const result = recommendGroup({
      providers: [claude(), codex([window("Weekly", 100)]), antigravity()],
    });
    const group = groupOf(result);

    expect(group.members.some((m) => m.ref.profileId === "codex")).toBe(false);
    expect(seatsOf(group, "claude", "claude-opus-5-5")).toContain("lead");
    expect(seatsOf(group, "agy", "gemini-4-pro")).toContain("reviewer");
    expect(result.notes).toContain("Codex is at 100% of its Weekly window, so it is left out.");
  });

  it("spends only the models in the pool of a pooled window", () => {
    const agy = entry({
      id: "agy",
      label: "Antigravity",
      models: [pooled("gemini-4-pro", "gemini"), pooled("agy-sonnet-4", "3p")],
      windows: [window("Gemini pool", 93, "gemini")],
    });
    const result = recommendGroup({ providers: [claude(), agy] });
    const group = groupOf(result);

    expect(group.members.some((m) => m.ref.model === "gemini-4-pro")).toBe(false);
    expect(seatsOf(group, "agy", "agy-sonnet-4")).toContain("reviewer");
    expect(result.notes.filter((note) => note.startsWith("Antigravity is at"))).toEqual([
      "Antigravity is at 93% of its Gemini pool window, so some of its models are left out.",
    ]);
  });

  it("does not say window twice when the window's own name already ends in limit", () => {
    const agy = entry({
      id: "agy",
      label: "Antigravity",
      models: [model("gemini-4-pro")],
      windows: [window("Gemini Models weekly limit", 93)],
    });
    const result = recommendGroup({ providers: [claude(), agy] });

    expect(result.notes).toContain(
      "Antigravity is at 93% of its Gemini Models weekly limit, so it is left out.",
    );
  });

  it("spends every model of a tool when the window belongs to no pool", () => {
    const agy = entry({
      id: "agy",
      label: "Antigravity",
      models: [pooled("gemini-4-pro", "gemini"), pooled("agy-sonnet-4", "3p")],
      windows: [window("Quota", 95)],
    });
    const result = recommendGroup({ providers: [claude(), agy] });

    expect(groupOf(result).members.some((m) => m.ref.profileId === "agy")).toBe(false);
    expect(result.notes).toContain("Antigravity is at 95% of its Quota window, so it is left out.");
  });

  it("leaves out only the Claude models a model-scoped window names", () => {
    const result = recommendGroup({
      providers: [claude([window("Weekly Opus", 100, "Opus")]), codex()],
    });
    const group = groupOf(result);

    expect(group.members.some((m) => m.ref.model === "claude-opus-5-5")).toBe(false);
    expect(seatsOf(group, "claude", "claude-sonnet-5-5")).toContain("reviewer");
    expect(result.notes).toContain(
      "Claude Code is at 100% of its Weekly Opus window, so some of its models are left out.",
    );
  });

  it("does not tell the user to connect a provider that is connected but at its limit", () => {
    const result = recommendGroup({
      providers: [claude(), codex([window("Weekly", 100)])],
    });

    expect(result.notes).toContain("Codex is at 100% of its Weekly window, so it is left out.");
    expect(result.notes.some((note) => note.includes("Connect a second provider"))).toBe(false);
    expect(result.notes).toContain(
      "No other connected tool has room left to review the work until a limit resets.",
    );
  });

  it("names the worst window of a tool that is left out", () => {
    const result = recommendGroup({
      providers: [claude(), codex([window("Weekly", 90), window("5-hour", 96.6)])],
    });

    expect(result.notes.filter((note) => note.startsWith("Codex is at"))).toEqual([
      "Codex is at 97% of its 5-hour window, so it is left out.",
    ]);
  });

  it("still suggests a team when every connected tool is at its limit", () => {
    const result = recommendGroup({
      providers: [claude([window("5-hour", 90)]), codex([window("Weekly", 100)])],
    });

    expect(result.group).toEqual(recommendGroup({ providers: [claude(), codex()] }).group);
    expect(result.notes.filter((note) => note === EVERY_TOOL_SPENT)).toHaveLength(1);
    expect(result.notes.some((note) => note.includes("left out"))).toBe(false);
  });

  it("keeps a tool at 84% of a window and leaves it out at 85%", () => {
    const at84 = groupOf(recommendGroup({ providers: [claude(), codex([window("Weekly", 84)])] }));
    const at85 = groupOf(recommendGroup({ providers: [claude(), codex([window("Weekly", 85)])] }));

    expect(seatsOf(at84, "codex", "gpt-6.2-sol")).toContain("reviewer");
    expect(at85.members.some((m) => m.ref.profileId === "codex")).toBe(false);
  });

  it("uses the cutoff it is given instead of the default", () => {
    const providers = [claude(), codex([window("Weekly", 89)])];

    const lenient = groupOf(recommendGroup({ providers, cutoffPercent: 90 }));
    const strict = groupOf(recommendGroup({ providers, cutoffPercent: 80 }));

    expect(seatsOf(lenient, "codex", "gpt-6.2-sol")).toContain("reviewer");
    expect(strict.members.some((m) => m.ref.profileId === "codex")).toBe(false);
  });

  it("treats a tool with no quota reading, or no windows, as having room", () => {
    const unread = recommendGroup({ providers: [claude(), codex()] });
    const empty = recommendGroup({ providers: [claude([]), codex([])] });

    expect(empty).toEqual(unread);
    expect(seatsOf(groupOf(unread), "codex", "gpt-6.2-sol")).toContain("reviewer");
    expect(unread.notes.some((note) => note.includes("usage limit"))).toBe(false);
    expect(unread.notes.some((note) => note.includes("left out"))).toBe(false);
  });
});

describe("inferStrength", () => {
  it.each([
    ["claude-haiku-5-5", "light"],
    ["claude-sonnet-5-5", "standard"],
    ["claude-opus-5-5", "heavy"],
    ["gpt-6.2-sol", "heavy"],
    ["gpt-6.2-mini", "light"],
    ["qwen3.7-max", "heavy"],
    ["deepseek-v4.1-flash", "light"],
    ["gemini-4-neon-high", "standard"],
    ["opencode-go/muse-ember-1.1-free", "light"],
  ] as const)("reads %s as %s", (id, expected) => {
    expect(inferStrength({ id, label: id })).toBe(expected);
  });
});
