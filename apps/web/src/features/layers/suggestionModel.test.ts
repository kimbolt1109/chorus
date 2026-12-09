import {
  GroupPolicySchema,
  recommendGroup,
  type Group,
  type GroupMember,
  type GroupReadiness,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoBackendCall } from "@/features/demo/demoBackends";
import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";

import {
  findSameTeam,
  isSameTeam,
  readinessSentence,
  SUGGESTED_TEAM_NAME,
  suggestedRows,
  teamPatch,
  toSavedGroup,
  withGroup,
} from "./suggestionModel";

const providers = withDemoOpenCode(createDemoData().shell).providers;

function member(
  id: string,
  profileId: string,
  model: string,
  seats: GroupMember["seats"],
  strength: GroupMember["strength"] = "standard",
  effort?: "high",
): GroupMember {
  return {
    id,
    ref: effort === undefined ? { profileId, model } : { profileId, model, effort },
    seats,
    strength,
    lens: null,
  };
}

function group(id: string, name: string, members: GroupMember[]): Group {
  return { id, name, members, policy: GroupPolicySchema.parse({}), advancedRouting: null };
}

const SUGGESTION = group("chief-suggestion", "Chief's suggestion", [
  member("claude:opus-5.5", "claude", "opus-5.5", ["lead", "builder"], "heavy", "high"),
  member("codex:gpt-6.2-sol", "codex", "gpt-6.2-sol", ["voice", "reviewer", "builder"], "heavy"),
]);

function readiness(overrides: Partial<GroupReadiness>): GroupReadiness {
  return {
    canRunTeam: true,
    teamReason: null,
    canRunCouncil: true,
    councilReason: null,
    canRunFugu: true,
    fuguReason: null,
    ...overrides,
  };
}

describe("suggestedRows", () => {
  it("names each model on its provider with its sprite, the seats in Settings order and the strength", () => {
    const rows = suggestedRows(SUGGESTION, providers);
    expect(rows.map((row) => [row.model, row.provider, row.sprite, row.effort])).toEqual([
      ["opus-5.5", "Claude", "claude", "high"],
      ["gpt-6.2-sol", "Codex", "codex", null],
    ]);
    expect(rows[1]?.seats.map((seat) => seat.label)).toEqual(["Builder", "Reviewer", "Voice"]);
    expect(rows[1]?.strengthLabel).toBe("Heavy");
  });

  it("lists the lead first, then builders, whatever order the members came in", () => {
    const reordered = group("g", "G", [
      member("a", "codex", "gpt-6.2-sol", ["voice"]),
      member("b", "agy", "gemini-4-neon-high", ["reviewer"]),
      member("c", "claude", "opus-5.5", ["builder"]),
      member("d", "opencode", "opencode-go/kimi-k2.5", ["lead"]),
    ]);
    expect(suggestedRows(reordered, providers).map((row) => row.key)).toEqual(["d", "c", "b", "a"]);
  });

  it("still names a model whose provider is gone", () => {
    const gone = group("g", "G", [member("a", "qwen-local", "q-9", ["lead"])]);
    expect(suggestedRows(gone, providers)[0]).toMatchObject({
      model: "q-9",
      provider: "qwen-local",
      sprite: "qwen",
    });
  });
});

describe("readinessSentence", () => {
  it("says everything it can run", () => {
    expect(readinessSentence(readiness({}))).toBe("Ready for a team run, a council and fugu.");
  });

  it("says a shared reason once", () => {
    const reason = "Needs at least two available voice models.";
    expect(
      readinessSentence(
        readiness({
          canRunCouncil: false,
          councilReason: reason,
          canRunFugu: false,
          fuguReason: reason,
        }),
      ),
    ).toBe("Ready for a team run. A council and fugu need at least two available voice models.");
  });

  it("gives the reason for the one mode it cannot run", () => {
    expect(
      readinessSentence(
        readiness({
          canRunTeam: false,
          teamReason: "Needs an available reviewer on a different provider than a builder.",
        }),
      ),
    ).toBe(
      "Ready for a council and fugu. A team run needs an available reviewer on a different provider than a builder.",
    );
  });

  it("says so when nothing can run", () => {
    expect(
      readinessSentence(
        readiness({
          canRunTeam: false,
          teamReason: "Needs an available lead model.",
          canRunCouncil: false,
          councilReason: "Needs an available chair (lead) model.",
          canRunFugu: false,
          fuguReason: "Needs an available chair (lead) model.",
        }),
      ),
    ).toBe(
      "Not ready to run yet. A team run needs an available lead model. A council and fugu need an available chair (lead) model.",
    );
  });
});

describe("isSameTeam", () => {
  it("matches the same models and seats under another id, name and member order", () => {
    const saved = group("saved-1", "My team", [
      member("x", "codex", "gpt-6.2-sol", ["builder", "voice", "reviewer"], "heavy"),
      member("y", "claude", "opus-5.5", ["builder", "lead"], "heavy", "high"),
    ]);
    expect(isSameTeam(saved, SUGGESTION)).toBe(true);
  });

  it("does not match when a seat, a strength, an effort or a model differs", () => {
    const [claude, codex] = SUGGESTION.members as [GroupMember, GroupMember];
    expect(
      isSameTeam(group("a", "A", [claude, { ...codex, seats: ["builder"] }]), SUGGESTION),
    ).toBe(false);
    expect(isSameTeam(group("b", "B", [claude, { ...codex, strength: "light" }]), SUGGESTION)).toBe(
      false,
    );
    expect(
      isSameTeam(
        group("c", "C", [{ ...claude, ref: { ...claude.ref, effort: "max" } }, codex]),
        SUGGESTION,
      ),
    ).toBe(false);
    expect(isSameTeam(group("d", "D", [claude]), SUGGESTION)).toBe(false);
  });

  it("finds the saved group that matches", () => {
    const other = group("other", "Other", [member("o", "agy", "gemini-4-neon-high", ["lead"])]);
    const twin = group("twin", "Twin", SUGGESTION.members);
    expect(findSameTeam([other, twin], SUGGESTION)).toBe(twin);
    expect(findSameTeam([other], SUGGESTION)).toBeUndefined();
  });
});

describe("saving a suggestion", () => {
  let counter = 0;
  const ids = () => ({ groupId: "fresh-group", memberId: () => `fresh-member-${++counter}` });

  it("gives the group and its members fresh ids and a name no saved group has", () => {
    counter = 0;
    const saved = toSavedGroup(SUGGESTION, [group("g1", SUGGESTED_TEAM_NAME, [])], ids());
    expect(saved.id).toBe("fresh-group");
    expect(saved.name).toBe(`${SUGGESTED_TEAM_NAME} 2`);
    expect(saved.members.map((entry) => entry.id)).toEqual(["fresh-member-1", "fresh-member-2"]);
    expect(saved.members.map((entry) => entry.ref)).toEqual(
      SUGGESTION.members.map((entry) => entry.ref),
    );
    expect(saved.policy).toEqual(SUGGESTION.policy);
    expect(isSameTeam(saved, SUGGESTION)).toBe(true);
  });

  it("adds a group with a new id and replaces one that has the same id", () => {
    const first = group("one", "One", SUGGESTION.members);
    const second = group("two", "Two", SUGGESTION.members);
    expect(withGroup([first], second).map((entry) => entry.id)).toEqual(["one", "two"]);
    const renamed = { ...first, name: "Renamed" };
    expect(withGroup([first, second], renamed)).toEqual([renamed, second]);
  });

  it("patches the groups and makes the saved one the default", () => {
    const existing = group("one", "One", SUGGESTION.members);
    const saved = group("two", "Two", SUGGESTION.members);
    expect(teamPatch([existing], saved)).toEqual({
      groups: [existing, saved],
      defaultGroupId: "two",
    });
  });
});

describe("the demo suggestion", () => {
  const scorecard = (demoBackendCall("orchestration.scorecard", {}) as { entries: never[] })
    .entries;
  const { group: suggested } = recommendGroup({ providers, scorecard });

  it("leads with the best-scored model and reviews on another provider", () => {
    expect(suggested).not.toBeNull();
    const rows = suggestedRows(suggested as Group, providers);
    expect(rows[0]).toMatchObject({ model: "opus-5.5", provider: "Claude" });
    expect(rows[0]?.seats.map((seat) => seat.seat)).toContain("lead");
    const reviewer = rows.find((row) => row.seats.some((seat) => seat.seat === "reviewer"));
    expect(reviewer?.provider).not.toBe("Claude");
    expect(rows.some((row) => row.provider === "OpenCode")).toBe(true);
  });
});
