import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readFilesBesideRules } from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { canStopTools, readGuardHooks } from "./claudeGuardHooks.js";

describe("canStopTools", () => {
  it.each([
    ["with a hook before tools", { hooks: { PreToolUse: [{ hooks: [] }] } }, true],
    ["with such hooks of another shape", { hooks: { PreToolUse: {} } }, true],
    ["with none left before tools", { hooks: { PreToolUse: [], Stop: [{}] } }, false],
    ["with hooks for other moments", { hooks: { Stop: [{}], PostToolUse: [{}] } }, false],
    ["without hooks", { permissions: { allow: ["Bash"] } }, false],
  ])("reads settings %s", (_what, settings, expected) => {
    expect(canStopTools(settings)).toBe(expected);
  });
});

describe("readGuardHooks", () => {
  const GUARD = { hooks: { PreToolUse: [{ hooks: [] }] } };
  let home: string;
  let cwd: string;

  beforeEach(() => {
    home = createTempDir("chorus-guards-");
    cwd = createTempDir("chorus-guards-");
  });
  afterEach(removeTempDirs);

  function put(path: string, content: unknown): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(content));
    return path;
  }
  const read = async (platform = process.platform) =>
    readGuardHooks(await readFilesBesideRules(cwd, { HOME: home, USERPROFILE: home }, platform));
  /** Installs plugins of which those named `guard...` bring a hook that can stop a tool. */
  function install(...names: string[]): void {
    const plugins = names.map((name) => {
      const installPath = join(home, "plugins", name);
      put(join(installPath, "hooks", "hooks.json"), name.startsWith("guard") ? GUARD : {});
      return [name, [{ scope: "user", installPath }]];
    });
    const list = { version: 2, plugins: Object.fromEntries(plugins) };
    put(join(home, ".claude", "plugins", "installed_plugins.json"), list);
  }

  it("tells the user's settings from the project's", async () => {
    const none = { inUserSettings: false, inProjectSettings: false, plugins: [] };
    expect(await read()).toEqual(none);

    put(join(cwd, ".claude", "settings.local.json"), GUARD);
    expect(await read()).toEqual({ ...none, inProjectSettings: true });
    put(join(home, ".claude", "settings.json"), GUARD);
    expect(await read()).toEqual({ ...none, inProjectSettings: true, inUserSettings: true });
  });

  it("names the plugins that bring one, unless they are switched off", async () => {
    install("guard@shop", "guard-off@shop", "guard-theirs@shop", "tools@shop");
    const switches = { "guard@shop": true, "guard-off@shop": true, "tools@shop": true };
    put(join(home, ".claude", "settings.json"), {
      enabledPlugins: { ...switches, "gone@shop": true },
    });
    put(join(cwd, ".claude", "settings.json"), {
      enabledPlugins: { "guard-off@shop": false, "guard-theirs@shop": true },
    });

    expect((await read()).plugins).toEqual(["guard@shop", "guard-theirs@shop"]);
  });

  it("counts every plugin that is on while the list of the installed ones cannot be opened", async () => {
    mkdirSync(join(home, ".claude", "plugins", "installed_plugins.json"), { recursive: true });
    const enabledPlugins = { "tools@shop": true, "off@shop": false };
    put(join(home, ".claude", "settings.json"), { enabledPlugins });

    expect((await read()).plugins).toEqual(["tools@shop"]);
  });

  // Claude Code follows the main repository's local settings in a worktree, except on Windows.
  it("looks for the project's in the main repository of a worktree", async () => {
    const main = createTempDir("chorus-guards-");
    const gitDir = join(main, ".git", "worktrees", "one");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    writeFileSync(join(cwd, ".git"), `gitdir: ${gitDir}\n`);
    put(join(main, ".claude", "settings.local.json"), GUARD);

    expect((await read("linux")).inProjectSettings).toBe(true);
    expect((await read("win32")).inProjectSettings).toBe(false);
  });
});
