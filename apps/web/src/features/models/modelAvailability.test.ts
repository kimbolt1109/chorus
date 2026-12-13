import type { ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { demoProvider, demoProviders } from "./modelPicker.fixtures";
import {
  firstModelRef,
  modelIssue,
  planModeToolIds,
  readyTools,
  reviewerToolIds,
} from "./modelAvailability";

function changed(id: string, change: (entry: ProviderEntry) => ProviderEntry): ProviderEntry[] {
  return demoProviders().map((entry) => (entry.profile.id === id ? change(entry) : entry));
}

const off = (entry: ProviderEntry): ProviderEntry => ({
  ...entry,
  profile: { ...entry.profile, enabled: false },
});

describe("modelIssue", () => {
  const ref = { profileId: "codex", model: "gpt-6.2-sol" };

  it("says nothing for a model whose tool is on and ready", () => {
    expect(modelIssue(ref, demoProviders())).toBeNull();
  });

  it("names a tool that is off, missing, signed out or not set up", () => {
    expect(modelIssue(ref, changed("codex", off))).toBe("Codex is turned off");
    expect(
      modelIssue(
        ref,
        changed("codex", (entry) =>
          entry.status === null
            ? entry
            : { ...entry, status: { ...entry.status, installed: false } },
        ),
      ),
    ).toBe("Codex is not installed");
    expect(
      modelIssue(
        ref,
        changed("codex", (entry) =>
          entry.status === null ? entry : { ...entry, status: { ...entry.status, signedIn: "no" } },
        ),
      ),
    ).toBe("Codex is not signed in");
    expect(modelIssue({ profileId: "ghost", model: "x" }, demoProviders())).toBe(
      "its tool is not set up",
    );
  });
});

describe("planModeToolIds and reviewerToolIds", () => {
  const replay: ProviderEntry = {
    ...demoProvider("claude"),
    profile: { ...demoProvider("claude").profile, id: "replay", kind: "replay" },
  };
  const noPlan: ProviderEntry = {
    ...demoProvider("agy"),
    capabilities: { ...demoProvider("agy").capabilities, permissionModes: ["ask", "edits"] },
  };

  it("lists the tools that can answer read-only, turned-off ones included", () => {
    const providers = [...changed("opencode", off).filter((e) => e.profile.id !== "agy"), noPlan];
    expect(planModeToolIds([...providers, replay])).toEqual([
      "claude",
      "codex",
      "opencode",
      "replay",
    ]);
  });

  it("never offers the Replay test tool as a reviewer", () => {
    expect(reviewerToolIds([demoProvider("codex"), noPlan, replay])).toEqual(["codex"]);
  });
});

describe("readyTools and firstModelRef", () => {
  it("keeps the tools that are on, ready and list a model, real ones only when there are any", () => {
    const replay: ProviderEntry = {
      ...demoProvider("claude"),
      profile: { ...demoProvider("claude").profile, id: "replay", kind: "replay" },
    };
    expect(readyTools([...changed("codex", off), replay]).map((e) => e.profile.id)).toEqual([
      "claude",
      "agy",
      "opencode",
    ]);
    expect(readyTools([replay]).map((entry) => entry.profile.id)).toEqual(["replay"]);
  });

  it("takes a tool's first model with its default effort", () => {
    expect(firstModelRef(demoProvider("claude"))).toEqual({
      profileId: "claude",
      model: "opus-5.5",
      effort: "high",
    });
    expect(firstModelRef({ ...demoProvider("claude"), status: null })).toBeNull();
  });
});
