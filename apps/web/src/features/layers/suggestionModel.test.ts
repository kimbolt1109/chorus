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

import { readinessSentence, suggestedRows } from "./suggestionModel";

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
