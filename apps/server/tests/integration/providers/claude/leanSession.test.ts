import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { OpenSessionOptions } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

import { profile } from "./replaySession.js";

let home: string;
let cwd: string;
/** What a settings file held when the CLI would have started; it is deleted after that. */
let settingsFile: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chorus-claude-lean-"));
  cwd = join(home, "project");
  mkdirSync(cwd);
  settingsFile = undefined;
  writeUserFile("settings.json", JSON.stringify({ enabledPlugins: { "tools@shop": true } }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeUserFile(name: string, text: string): void {
  const path = join(home, ".claude", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** The arguments a session would start the CLI with; no process is started. */
async function argsFor(
  options: Partial<OpenSessionOptions>,
  { lean = false }: { lean?: boolean } = {},
): Promise<string[]> {
  let args: string[] = [];
  const adapter = createClaudeAdapter(profile({ lean }), {
    ...depsStub(),
    dataDir: home,
    env: { USERPROFILE: home, HOME: home },
    spawn: (launch) => {
      args = launch.args;
      const settings = args[args.indexOf("--settings") + 1] ?? "";
      if (existsSync(settings)) settingsFile = readFileSync(settings, "utf8");
      throw new Error("no process in this test");
    },
  });
  const opening = adapter.open({ cwd, model: { model: "haiku" }, mode: "plan", ...options });
  await expect(opening).rejects.toThrow();
  return args;
}

const settingsOf = (args: string[]) => {
  const at = args.indexOf("--settings");
  if (at === -1) return undefined;
  return JSON.parse(settingsFile ?? args[at + 1] ?? "") as Record<string, object>;
};

describe("a lean Claude session that keeps the user's settings", () => {
  const SEAT = { lean: true, disableHooks: true, keepUserSettings: true };

  // Their permission rules, and the backend "Use everywhere" writes, are in the settings.
  it("loads them, without the user's plugins, hooks and MCP servers", async () => {
    const args = await argsFor(SEAT);

    expect(args).not.toContain("--setting-sources");
    expect(args).toContain("--strict-mcp-config");
    expect(settingsOf(args)).toEqual({
      disableAllHooks: true,
      enabledPlugins: { "tools@shop": false },
    });
  });

  describe("for a team's worker", () => {
    const WORKER = { lean: true, keepUserSettings: true };

    it("runs the project's hooks while the user has none", async () => {
      expect(settingsOf(await argsFor(WORKER))).toEqual({
        enabledPlugins: { "tools@shop": false },
      });
    });

    it("runs no hooks when the user has some, because only all can be turned off", async () => {
      writeUserFile("settings.json", JSON.stringify({ hooks: { Stop: [{ hooks: [] }] } }));

      expect(settingsOf(await argsFor(WORKER))).toEqual({ disableAllHooks: true });
    });

    it("hides the user's own skills and commands, but none that the project has too", async () => {
      writeUserFile("settings.json", "{}");
      writeUserFile("skills/deploy/SKILL.md", "own");
      writeUserFile("skills/shared/SKILL.md", "own");
      writeUserFile("commands/git/sync.md", "own");
      mkdirSync(join(cwd, ".claude", "skills", "shared"), { recursive: true });

      expect(settingsOf(await argsFor(WORKER))).toEqual({
        skillOverrides: { deploy: "off", "git:sync": "off" },
      });
    });

    it("hands over settings too long for a command line as a file", async () => {
      const names = Array.from({ length: 400 }, (_, index) => `a-skill-of-the-owner-${index}`);
      for (const name of names) writeUserFile(`skills/${name}/SKILL.md`, "own");

      const args = await argsFor(WORKER);

      expect(args.join(" ").length).toBeLessThan(2_000);
      expect(Object.keys(settingsOf(args)?.["skillOverrides"] ?? {})).toHaveLength(400);
    });
  });

  it("still leaves them out when the owner made the whole profile lean", async () => {
    const args = await argsFor(SEAT, { lean: true });

    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(settingsOf(args)).toEqual({ disableAllHooks: true });
  });

  it("changes nothing for other sessions", async () => {
    const lean = await argsFor({ lean: true });
    expect(lean[lean.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(settingsOf(lean)).toBeUndefined();

    const full = await argsFor({ keepUserSettings: true });
    expect(full).not.toContain("--strict-mcp-config");
    expect(settingsOf(full)).toBeUndefined();
  });
});
