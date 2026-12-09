import type { PermissionMode } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { defaultModelChoice, resolveProject, soloPermissionMode } from "./todayComposerModel";

const { shell } = createDemoData();
const chorus = shell.projects[0];
const ledgerline = shell.projects[1];
if (chorus === undefined || ledgerline === undefined) throw new Error("The demo has no projects");

describe("resolveProject", () => {
  it("uses the first project until the owner picks one", () => {
    expect(resolveProject(shell.projects, undefined, "solo")).toBe(chorus);
    expect(resolveProject(shell.projects, "ledgerline", "council")).toBe(ledgerline);
  });

  it("allows Scratch for a thread and a council but not for a team run", () => {
    expect(resolveProject(shell.projects, null, "solo")).toBeNull();
    expect(resolveProject(shell.projects, null, "council")).toBeNull();
    expect(resolveProject(shell.projects, null, "team")).toBe(chorus);
  });

  it("falls back to the first project when the picked one is gone", () => {
    expect(resolveProject(shell.projects, "removed", "solo")).toBe(chorus);
  });
});

describe("defaultModelChoice", () => {
  it("starts from the project's default model", () => {
    expect(defaultModelChoice(shell.providers, chorus, null)).toEqual({
      profileId: "claude",
      model: { model: "opus-5.5" },
    });
  });

  it("carries the project's default effort", () => {
    const project = {
      ...chorus,
      defaultModel: { profileId: "codex", model: "gpt-6.2-sol", effort: "max" as const },
    };
    expect(defaultModelChoice(shell.providers, project, null)?.model).toEqual({
      model: "gpt-6.2-sol",
      effort: "max",
    });
  });

  it("uses the owner's default tool in Scratch and skips tools that are turned off", () => {
    expect(defaultModelChoice(shell.providers, null, "codex")?.profileId).toBe("codex");
    const off = shell.providers.map((entry) =>
      entry.profile.id === "claude"
        ? { ...entry, profile: { ...entry.profile, enabled: false } }
        : entry,
    );
    expect(defaultModelChoice(off, null, null)?.profileId).toBe("codex");
  });

  it("has nothing to start with when no tool lists a model", () => {
    const bare = shell.providers.map((entry) => ({
      ...entry,
      status: entry.status === null ? null : { ...entry.status, models: [] },
    }));
    expect(defaultModelChoice(bare, null, null)).toBeNull();
  });
});

describe("soloPermissionMode", () => {
  const claude = shell.providers[0];

  it("takes the project's mode, then the owner's, among the modes the tool supports", () => {
    expect(soloPermissionMode(claude, { ...chorus, defaultMode: "edits" }, "ask")).toBe("edits");
    expect(soloPermissionMode(claude, null, "plan")).toBe("plan");
    const modes: PermissionMode[] = ["plan"];
    const limited = claude && {
      ...claude,
      capabilities: { ...claude.capabilities, permissionModes: modes },
    };
    expect(soloPermissionMode(limited, chorus, "ask")).toBe("plan");
  });

  it("has no mode without a tool", () => {
    expect(soloPermissionMode(undefined, chorus, "ask")).toBeUndefined();
  });
});
