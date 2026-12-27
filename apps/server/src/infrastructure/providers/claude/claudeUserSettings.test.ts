import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hasUserHooks, readUserPlugins } from "./claudeUserSettings.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chorus-claude-plugins-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeSettings(folder: string, text: string | Buffer): void {
  mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, folder, "settings.json"), text);
}

const PLUGINS = JSON.stringify({ enabledPlugins: { "tools@shop": true, "old@shop": false } });

describe("readUserPlugins", () => {
  it("names the plugins of the user's settings, in the home folder of each system", async () => {
    writeSettings(".claude", PLUGINS);

    expect(await readUserPlugins({ UserProfile: home }, "win32")).toEqual([
      "tools@shop",
      "old@shop",
    ]);
    expect(await readUserPlugins({ HOME: home }, "linux")).toEqual(["tools@shop", "old@shop"]);
  });

  it("follows a moved config folder", async () => {
    writeSettings("moved", PLUGINS);
    const env = { CLAUDE_CONFIG_DIR: join(home, "moved"), USERPROFILE: home, HOME: home };

    expect(await readUserPlugins(env)).toEqual(["tools@shop", "old@shop"]);
  });

  // Notepad and PowerShell write these, and Claude Code reads them.
  it.each([
    ["UTF-8 with a byte order mark", Buffer.from("\ufeff" + PLUGINS, "utf8")],
    ["UTF-16", Buffer.from("\ufeff" + PLUGINS, "utf16le")],
  ])("reads settings in %s", async (_encoding, bytes) => {
    writeSettings(".claude", bytes);

    expect(await readUserPlugins({ USERPROFILE: home, HOME: home })).toHaveLength(2);
    expect(await hasUserHooks({ USERPROFILE: home, HOME: home })).toBe(false);
  });

  it.each([
    ["that are not JSON", "{ enabledPlugins"],
    ["without plugins", "{}"],
    ["with plugins of another shape", '{"enabledPlugins":["tools@shop"]}'],
    ["that hold nothing", "null"],
  ])("names none for settings %s", async (_what, text) => {
    writeSettings(".claude", text);

    expect(await readUserPlugins({ USERPROFILE: home, HOME: home })).toEqual([]);
  });

  it("names none without settings, or without a home folder", async () => {
    expect(await readUserPlugins({ USERPROFILE: home, HOME: home })).toEqual([]);
    expect(await readUserPlugins({})).toEqual([]);
  });
});

describe("hasUserHooks", () => {
  const isSet = () => hasUserHooks({ USERPROFILE: home, HOME: home });

  it.each([
    ["with a hook", '{"hooks":{"Stop":[{"hooks":[]}]}}', true],
    ["with hooks of another shape", '{"hooks":{"Stop":{}}}', true],
    ["with an event that has none", '{"hooks":{"Stop":[]}}', false],
    ["without hooks", '{"permissions":{}}', false],
    ["that are not JSON", "{ hooks", true],
  ])("reads settings %s", async (_what, text, expected) => {
    writeSettings(".claude", text);

    expect(await isSet()).toBe(expected);
  });

  it("is false without settings, or without a home folder", async () => {
    expect(await isSet()).toBe(false);
    expect(await hasUserHooks({})).toBe(false);
  });
});
