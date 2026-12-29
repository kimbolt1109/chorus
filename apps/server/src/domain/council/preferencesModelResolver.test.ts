import {
  DEFAULT_PREFERENCES,
  GroupSchema,
  type Group,
  type ModelInfo,
  type ProviderEntry,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aProviderEntry } from "@tests/support/entities.js";

import { PreferencesCouncilModelResolver } from "./preferencesModelResolver.js";

function aModel(id: string, defaultEffort?: ModelInfo["defaultEffort"]): ModelInfo {
  return {
    id,
    label: id,
    efforts: [],
    quotaPool: null,
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
  };
}

function aReadyEntry(
  profileId: string,
  models: ModelInfo[],
  overrides: {
    enabled?: boolean;
    installed?: boolean;
    signedIn?: "yes" | "no" | "unknown";
    modes?: ProviderEntry["capabilities"]["permissionModes"];
    probed?: boolean;
  } = {},
): ProviderEntry {
  const base = aProviderEntry(profileId);
  return {
    ...base,
    profile: { ...base.profile, enabled: overrides.enabled ?? true },
    capabilities: {
      ...base.capabilities,
      permissionModes: overrides.modes ?? ["plan", "ask"],
    },
    status:
      overrides.probed === false
        ? null
        : {
            profileId,
            installed: overrides.installed ?? true,
            version: "1.0.0",
            signedIn: overrides.signedIn ?? "yes",
            binaryPath: null,
            models,
            warnings: [],
            checkedAt: "2026-12-09T00:00:00.000Z",
          },
  };
}

function aGroup(id: string): Group {
  return GroupSchema.parse({
    id,
    name: `Group ${id}`,
    members: [
      { id: "m1", ref: { profileId: "p1", model: "a" }, seats: ["voice"], strength: "standard" },
    ],
    policy: {},
  });
}

function resolverFor(
  options: {
    groups?: Group[];
    defaultGroupId?: string | null;
    entries?: ProviderEntry[];
  } = {},
): PreferencesCouncilModelResolver {
  return new PreferencesCouncilModelResolver({
    preferences: () => ({
      ...DEFAULT_PREFERENCES,
      groups: options.groups ?? [],
      defaultGroupId: options.defaultGroupId ?? null,
    }),
    providerEntries: () => options.entries ?? [],
  });
}

describe("PreferencesCouncilModelResolver groups", () => {
  it("finds a saved group by id and lists every group", () => {
    const resolver = resolverFor({ groups: [aGroup("g1"), aGroup("g2")] });

    expect(resolver.getGroup("g2")?.name).toBe("Group g2");
    expect(resolver.getGroup("missing")).toBeNull();
    expect(resolver.listGroups().map((group) => group.id)).toEqual(["g1", "g2"]);
  });

  it("returns the default group, or null when none is set or the saved one is gone", () => {
    const groups = [aGroup("g1")];

    expect(resolverFor({ groups, defaultGroupId: "g1" }).getDefaultGroup()?.id).toBe("g1");
    expect(resolverFor({ groups, defaultGroupId: null }).getDefaultGroup()).toBeNull();
    expect(resolverFor({ groups, defaultGroupId: "deleted" }).getDefaultGroup()).toBeNull();
  });

  it("reads the preferences again on every call", () => {
    let groups: Group[] = [];
    const resolver = new PreferencesCouncilModelResolver({
      preferences: () => ({ ...DEFAULT_PREFERENCES, groups, defaultGroupId: null }),
      providerEntries: () => [],
    });

    expect(resolver.listGroups()).toEqual([]);
    groups = [aGroup("late")];
    expect(resolver.getGroup("late")?.id).toBe("late");
  });
});

describe("PreferencesCouncilModelResolver available models", () => {
  it("alternates between profiles so the first seats come from different accounts", () => {
    const resolver = resolverFor({
      entries: [
        aReadyEntry("claude", [aModel("opus"), aModel("sonnet")]),
        aReadyEntry("codex", [aModel("sol", "high"), aModel("mini")]),
      ],
    });

    expect(resolver.listAvailableModels()).toEqual([
      { profileId: "claude", model: "opus" },
      { profileId: "codex", model: "sol", effort: "high" },
      { profileId: "claude", model: "sonnet" },
      { profileId: "codex", model: "mini" },
    ]);
  });

  it("leaves out profiles that are disabled, not installed, signed out, not probed or without Plan mode", () => {
    const resolver = resolverFor({
      entries: [
        aReadyEntry("ok", [aModel("m")]),
        aReadyEntry("unknown-login", [aModel("m")], { signedIn: "unknown" }),
        aReadyEntry("off", [aModel("m")], { enabled: false }),
        aReadyEntry("missing", [aModel("m")], { installed: false }),
        aReadyEntry("out", [aModel("m")], { signedIn: "no" }),
        aReadyEntry("fresh", [aModel("m")], { probed: false }),
        aReadyEntry("no-plan", [aModel("m")], { modes: ["ask"] }),
      ],
    });

    expect(resolver.listAvailableModels().map((ref) => ref.profileId)).toEqual([
      "ok",
      "unknown-login",
    ]);
  });

  it("offers the Replay test tool only when no real tool can answer", () => {
    const ready = aReadyEntry("replay", [aModel("replay-fast")]);
    const replay: ProviderEntry = { ...ready, profile: { ...ready.profile, kind: "replay" } };
    const profilesOf = (...entries: ProviderEntry[]) =>
      resolverFor({ entries })
        .listAvailableModels()
        .map((ref) => ref.profileId);
    const claude = aReadyEntry("claude", [aModel("opus"), aModel("sonnet")]);
    const codex = aReadyEntry("codex", [aModel("sol")]);

    expect(profilesOf(claude, codex, replay)).toEqual(["claude", "codex", "claude"]);
    expect(profilesOf(replay)).toEqual(["replay"]);
    expect(
      profilesOf(
        aReadyEntry("out", [aModel("m")], { signedIn: "no" }),
        aReadyEntry("empty", []),
        replay,
      ),
    ).toEqual(["replay"]);
  });

  it("offers nothing when there are no profiles", () => {
    expect(resolverFor().listAvailableModels()).toEqual([]);
  });
});
