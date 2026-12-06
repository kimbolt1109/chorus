import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AGY_APP_DATA_DIR,
  agyProfileDir,
  buildAgyLaunch,
  prepareAgyProfile,
} from "@/infrastructure/providers/acp/agyLaunch.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "chorus-agy-launch-"));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const PROFILE = { id: "agy-main", kind: "acp", flavor: "agy" } as ProviderProfile;

function settingsOf(profileDir: string): unknown {
  return JSON.parse(readFileSync(join(profileDir, AGY_APP_DATA_DIR, "settings.json"), "utf8"));
}

describe("agyProfileDir", () => {
  it("is keyed by profile and permission level so a resume finds its own conversations", () => {
    const strict = agyProfileDir(dataDir, "agy-main", "strict");
    expect(strict).toBe(join(dataDir, "agy", "agy-main", "strict"));
    expect(agyProfileDir(dataDir, "agy-main", "strict")).toBe(strict);
    expect(agyProfileDir(dataDir, "agy-main", "request-review")).not.toBe(strict);
    expect(agyProfileDir(dataDir, "other", "strict")).not.toBe(strict);
  });

  it("keeps odd profile ids inside one folder name", () => {
    expect(agyProfileDir(dataDir, "../evil/id", "strict")).toBe(
      join(dataDir, "agy", ".._evil_id", "strict"),
    );
    expect(agyProfileDir(dataDir, "..", "strict")).toBe(join(dataDir, "agy", "_", "strict"));
  });
});

describe("prepareAgyProfile", () => {
  it("writes the permission level into the private profile's settings.json", () => {
    const dir = prepareAgyProfile(dataDir, "agy-main", "strict");
    expect(settingsOf(dir)).toEqual({ toolPermission: "strict", agentMode: "default" });
  });

  it("keeps other settings already in the file and rewrites only what Chorus owns", () => {
    const dir = agyProfileDir(dataDir, "agy-main", "strict");
    mkdirSync(join(dir, AGY_APP_DATA_DIR), { recursive: true });
    writeFileSync(
      join(dir, AGY_APP_DATA_DIR, "settings.json"),
      JSON.stringify({ toolPermission: "always-proceed", theme: "dark" }),
    );
    prepareAgyProfile(dataDir, "agy-main", "strict");
    expect(settingsOf(dir)).toEqual({
      toolPermission: "strict",
      agentMode: "default",
      theme: "dark",
    });
  });

  it("replaces a settings file that is not valid JSON", () => {
    const dir = agyProfileDir(dataDir, "agy-main", "strict");
    mkdirSync(join(dir, AGY_APP_DATA_DIR), { recursive: true });
    writeFileSync(join(dir, AGY_APP_DATA_DIR, "settings.json"), "{ nope");
    prepareAgyProfile(dataDir, "agy-main", "strict");
    expect(settingsOf(dir)).toEqual({ toolPermission: "strict", agentMode: "default" });
  });
});

describe("buildAgyLaunch", () => {
  const deps = (): AdapterDeps =>
    depsStub({ dataDir, env: { PATH: "x", GEMINI_HOME: "g", SSH_CONNECTION: "s" } });

  it("starts `agy acp` on the private profile with auto-update off", () => {
    const spec = buildAgyLaunch({
      profile: PROFILE,
      deps: deps(),
      binary: "C:\\agy\\agy.EXE",
      mode: { level: "strict", sessionModes: ["default"] },
    });
    expect(spec.command).toBe("C:\\agy\\agy.EXE");
    expect(spec.args).toEqual([
      "acp",
      "--gemini-dir",
      agyProfileDir(dataDir, "agy-main", "strict"),
      "--app-data-dir",
      "antigravity-acp",
    ]);
    expect(spec.env).toMatchObject({ PATH: "x", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  });

  it("keeps the user's own environment as it is", () => {
    const spec = buildAgyLaunch({
      profile: PROFILE,
      deps: deps(),
      binary: "agy",
      mode: { level: "strict", sessionModes: null },
    });
    expect(spec.env).toEqual({
      PATH: "x",
      GEMINI_HOME: "g",
      SSH_CONNECTION: "s",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
    expect("removeEnv" in spec).toBe(false);
  });

  it("sets no variable that redirects the profile or the sign-in storage", () => {
    const spec = buildAgyLaunch({
      profile: PROFILE,
      deps: depsStub({ dataDir, env: { PATH: "x" } }),
      binary: "agy",
      mode: { level: "strict", sessionModes: null },
    });
    expect(Object.keys(spec.env).sort()).toEqual(["AGY_CLI_DISABLE_AUTO_UPDATE", "PATH"]);
  });

  it("needs a permission level", () => {
    expect(() =>
      buildAgyLaunch({
        profile: PROFILE,
        deps: deps(),
        binary: "agy",
        mode: { level: null, sessionModes: null },
      }),
    ).toThrow(/permission level/);
  });
});
