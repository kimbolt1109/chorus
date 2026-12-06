import type { ProviderProfile } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { genericFlavor, limitCapabilities } from "@/infrastructure/providers/acp/acpFlavor.js";
import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import type { SessionConfig } from "@/infrastructure/providers/acp/acpConfig.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

const AGENT: AgentFacts = {
  name: "Some agent",
  version: "1.0.0",
  canResume: false,
  canLoad: false,
  canFork: false,
  acceptsImages: false,
  advertisesHttpMcp: false,
  advertisesSystemPromptAppend: false,
};

const PROFILE: ProviderProfile = {
  id: "acp-main",
  kind: "acp",
  label: "Some agent",
  binaryPath: "C:\\a.exe",
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
};

const NO_CONFIG: SessionConfig = { model: null, effort: null, mode: null };
const WITH_MODEL: SessionConfig = {
  model: { id: "model", via: "option", current: "a", options: [{ value: "a", name: "A" }] },
  effort: null,
  mode: null,
};

describe("genericFlavor", () => {
  it("assumes nothing before the agent answers initialize", () => {
    expect(genericFlavor.capabilities()).toMatchObject({
      permissionModes: ["auto"],
      supportsResume: false,
      supportsFork: false,
      supportsModelSwitch: false,
      supportsMcpInjection: false,
      supportsSystemPromptAppend: false,
      reportsQuota: false,
    });
  });

  it("enables only what the agent advertised", () => {
    const caps = genericFlavor.sessionCapabilities(
      { ...AGENT, canLoad: true, canFork: true, acceptsImages: true, advertisesHttpMcp: true },
      WITH_MODEL,
    );
    expect(caps).toMatchObject({
      supportsResume: true,
      supportsFork: true,
      supportsImages: true,
      supportsMcpInjection: true,
      supportsModelSwitch: true,
      supportsModeSwitch: false,
    });
    expect(genericFlavor.sessionCapabilities(AGENT, NO_CONFIG)).toMatchObject({
      supportsResume: false,
      supportsModelSwitch: false,
    });
  });

  it("defaults launch args to `acp` and uses profile.launchArgs when set", () => {
    expect(genericFlavor.mapMode("auto")).toEqual({ level: null, sessionModes: null });
    expect(genericFlavor.mapMode("ask")).toBeNull();
    expect(genericFlavor.findBinary(PROFILE, depsStub())).toBe("C:\\a.exe");
    const env = { PATH: "x" };
    const mode = { level: null, sessionModes: null };
    expect(
      genericFlavor.launch({
        profile: PROFILE,
        deps: depsStub({ env }),
        binary: "C:\\a.exe",
        mode,
      }),
    ).toEqual({ command: "C:\\a.exe", args: ["acp"], env });
    expect(
      genericFlavor.launch({
        profile: { ...PROFILE, launchArgs: ["--acp", "--stdio"] },
        deps: depsStub({ env }),
        binary: "C:\\a.exe",
        mode,
      }),
    ).toEqual({ command: "C:\\a.exe", args: ["--acp", "--stdio"], env });
    expect(
      genericFlavor.launch({
        profile: { ...PROFILE, launchArgs: [] },
        deps: depsStub({ env }),
        binary: "C:\\a.exe",
        mode,
      }),
    ).toEqual({ command: "C:\\a.exe", args: [], env });
  });

  it("finds no in-band failure, no quota and no system prompt support", async () => {
    expect(
      genericFlavor.classifyReply({
        text: "x",
        stopReason: "end_turn",
        toolCallCount: 0,
        model: null,
        now: "2026-12-05T20:00:00.000Z",
      }),
    ).toBeNull();
    await expect(
      genericFlavor.readQuota({ deps: depsStub(), binary: "x", profileId: "p", timeoutMs: 10 }),
    ).resolves.toBeNull();
    expect(genericFlavor.systemPromptMeta("x", AGENT)).toBeUndefined();
  });
});

describe("limitCapabilities", () => {
  it("keeps a flag only while the agent still offers it", () => {
    const base = genericFlavor.capabilities();
    const wide = {
      ...base,
      supportsResume: true,
      supportsFork: true,
      supportsImages: true,
      supportsSystemPromptAppend: true,
    };
    expect(limitCapabilities(wide, AGENT)).toMatchObject({
      supportsResume: false,
      supportsFork: false,
      supportsImages: false,
      supportsSystemPromptAppend: false,
    });
    expect(
      limitCapabilities(wide, {
        ...AGENT,
        canResume: true,
        canFork: true,
        acceptsImages: true,
        advertisesSystemPromptAppend: true,
      }),
    ).toMatchObject({ supportsResume: true, supportsFork: true, supportsImages: true });
  });
});
