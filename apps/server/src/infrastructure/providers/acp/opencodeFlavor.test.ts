import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import { opencodeFlavor } from "@/infrastructure/providers/acp/opencodeFlavor.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

const PROFILE: ProviderProfile = {
  id: "opencode-main",
  kind: "acp",
  label: "opencode",
  binaryPath: null,
  enabled: true,
  flavor: "opencode",
  lean: false,
  maxConcurrentSessions: 2,
};

const NO_FACTS: AgentFacts = {
  name: null,
  version: null,
  canResume: false,
  canLoad: false,
  canFork: false,
  acceptsImages: false,
  advertisesHttpMcp: false,
  advertisesSystemPromptAppend: false,
};

function depsWithEnv(env: Record<string, string | undefined>): AdapterDeps {
  return depsStub({ env });
}

describe("opencode flavor", () => {
  it("offers plan and auto, the two agents opencode enforces itself", () => {
    expect(opencodeFlavor.capabilities()).toMatchObject({
      permissionModes: ["plan", "auto"],
      supportsModeSwitch: true,
      supportsSystemPromptAppend: false,
      reportsQuota: false,
      supportsSteer: false,
    });
    expect(opencodeFlavor.mapMode("plan")).toEqual({ level: null, sessionModes: ["plan"] });
    expect(opencodeFlavor.mapMode("auto")).toEqual({ level: null, sessionModes: ["build"] });
    expect(opencodeFlavor.mapMode("ask")).toBeNull();
    expect(opencodeFlavor.mapMode("full")).toBeNull();
  });

  it("launches `opencode acp` with the caller's environment untouched", () => {
    const env = { PATH: "x" };
    const spec = opencodeFlavor.launch({
      profile: PROFILE,
      deps: depsStub({ env }),
      binary: "C:\\npm\\opencode.exe",
      mode: { level: null, sessionModes: null },
    });
    expect(spec).toEqual({ command: "C:\\npm\\opencode.exe", args: ["acp"], env });
  });

  it("has no quota call and finds no failure in a reply", async () => {
    await expect(
      opencodeFlavor.readQuota({
        deps: depsWithEnv({}),
        binary: "x",
        profileId: "p",
        timeoutMs: 10,
      }),
    ).resolves.toBeNull();
    expect(
      opencodeFlavor.classifyReply({
        text: "Individual quota reached",
        stopReason: "end_turn",
        toolCallCount: 0,
        model: null,
        now: "2026-12-05T20:00:00.000Z",
      }),
    ).toBeNull();
    expect(opencodeFlavor.systemPromptMeta("x", NO_FACTS)).toBeUndefined();
  });

  describe("findBinary", () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "chorus-oc-"));
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it("uses the profile's own path whatever it is", () => {
      const profile = { ...PROFILE, binaryPath: "C:\\x\\opencode.exe" };
      expect(opencodeFlavor.findBinary(profile, depsWithEnv({}))).toBe("C:\\x\\opencode.exe");
    });

    it.runIf(process.platform === "win32")(
      "looks inside the npm package when PATH only has the .cmd shim",
      () => {
        const shims = join(root, "npm");
        const bin = join(shims, "node_modules", "@opencode", "cli", "bin");
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(shims, "opencode.cmd"), "");
        writeFileSync(join(bin, "opencode.exe"), "");
        expect(
          opencodeFlavor.findBinary(PROFILE, depsWithEnv({ PATH: shims, APPDATA: root })),
        ).toBe(join(bin, "opencode.exe"));
      },
    );

    it("reports null when opencode is nowhere", () => {
      expect(
        opencodeFlavor.findBinary(PROFILE, depsWithEnv({ PATH: "", APPDATA: root })),
      ).toBeNull();
    });
  });
});
