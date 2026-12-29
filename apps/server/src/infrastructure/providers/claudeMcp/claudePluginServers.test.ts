import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClaudeConfigFiles } from "./claudeConfigFiles.js";
import { ClaudePluginServers, readPluginList } from "./claudePluginServers.js";

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "uriel-plugins-"));
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

const PLUGIN = {
  id: "tools@my.shop",
  version: "1.2",
  enabled: true,
  installPath: "/cache/tools",
  mcpServers: { search: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/s.js"] } },
};

const files = (enabledPlugins: object): ClaudeConfigFiles => ({
  folder: "/work",
  configDir,
  chosenConfigDir: null,
  home: "/home",
  projectRoot: "/work",
  place: "/work",
  global: {},
  userSettings: { enabledPlugins },
  isComplete: true,
  areSettingsKnown: true,
  projectSettings: [],
  mainLocalSettings: {},
  mcpFiles: [],
});

describe("readPluginList", () => {
  it("names the servers of the plugins that are on, as Claude Code does", () => {
    const list = [PLUGIN, { ...PLUGIN, id: "off@shop", enabled: false }, { id: 5 }];
    expect(readPluginList(JSON.stringify(list), configDir)).toEqual([
      {
        name: "plugin:tools:search",
        entry: PLUGIN.mcpServers.search,
        root: "/cache/tools",
        data: join(configDir, "plugins", "data", "tools-my-shop"),
        version: "1.2",
      },
    ]);
  });

  it("uses the folder a plugin is really read from", () => {
    const list = [{ ...PLUGIN, readFromFolder: "/dev/tools", mcpServerNamespace: "t" }];
    expect(readPluginList(JSON.stringify(list), configDir)).toMatchObject([
      { name: "plugin:t:search", root: "/dev/tools" },
    ]);
  });

  it("is unknown when Claude Code did not answer with a list", () => {
    expect(readPluginList("Error", configDir)).toBeNull();
    expect(readPluginList("{}", configDir)).toBeNull();
  });
});

describe("ClaudePluginServers", () => {
  it("asks Claude Code only when a plugin is on, and once while the settings stay", async () => {
    const list = vi.fn(async () => JSON.stringify([PLUGIN]));
    const plugins = new ClaudePluginServers(list);

    expect(await plugins.read(files({ "tools@my.shop": false }))).toEqual([]);
    expect(list).not.toHaveBeenCalled();
    const on = files({ "tools@my.shop": true });
    expect(await plugins.read(on)).toHaveLength(1);
    expect(await plugins.read(on)).toHaveLength(1);
    expect(list).toHaveBeenCalledTimes(1);
    await plugins.read(files({ "tools@my.shop": true, "more@my.shop": true }));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("asks once for each project's own choice of plugins, also when they take turns", async () => {
    const list = vi.fn(async () => JSON.stringify([PLUGIN]));
    const plugins = new ClaudePluginServers(list);
    const one = files({ "tools@my.shop": true });
    const two = files({ "tools@my.shop": true, "more@my.shop": true });

    for (let turn = 0; turn < 3; turn += 1) {
      expect(await plugins.read(one)).toHaveLength(1);
      expect(await plugins.read(two)).toHaveLength(1);
    }

    expect(list).toHaveBeenCalledTimes(2);
  });

  it("asks again when Claude Code could not even be started", async () => {
    const list = vi.fn(async (): Promise<string | null> => "[]");
    list.mockRejectedValueOnce(new Error("no such program"));
    const plugins = new ClaudePluginServers(list);
    const on = files({ "tools@my.shop": true });

    expect(await plugins.read(on)).toBeNull();
    expect(await plugins.read(on)).toEqual([]);
  });

  it("asks again after a failure, and after an hour", async () => {
    let now = 0;
    const list = vi.fn(async (): Promise<string | null> => null);
    const plugins = new ClaudePluginServers(list, () => now);
    const on = files({ "tools@my.shop": true });

    expect(await plugins.read(on)).toBeNull();
    list.mockResolvedValue("[]");
    expect(await plugins.read(on)).toEqual([]);
    now = 61 * 60_000;
    await plugins.read(on);
    expect(list).toHaveBeenCalledTimes(3);
  });
});
