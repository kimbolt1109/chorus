import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { OpenSessionOptions } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createClaudeAdapter } from "@/infrastructure/providers/claude/claudeAdapter.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { recordingLogger, type LogEntry } from "@tests/support/loggers.js";

import { profile } from "./replaySession.js";

let home: string;
let cwd: string;
/** What a settings file held when the CLI would have started; it is deleted after that. */
let settingsFile: string | undefined;
/** The environment the CLI would have started with. */
let startEnv: Record<string, string | undefined>;
let logs: LogEntry[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chorus-claude-lean-"));
  cwd = join(home, "project");
  mkdirSync(cwd);
  settingsFile = undefined;
  logs = [];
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
  const { logger, entries } = recordingLogger();
  logs = entries;
  const adapter = createClaudeAdapter(profile({ lean }), {
    ...depsStub({ logger }),
    dataDir: home,
    env: { USERPROFILE: home, HOME: home },
    spawn: (launch) => {
      args = launch.args;
      startEnv = launch.env ?? {};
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

/** The rules that count when no allow rule may; undefined while all of them do. */
const policyOf = (args: string[]) => {
  const at = args.indexOf("--managed-settings");
  return at === -1 ? undefined : (JSON.parse(args[at + 1] ?? "") as Record<string, object>);
};
const policyWith = (rules: { ask?: string[]; deny?: string[] }) => ({
  allowManagedPermissionRulesOnly: true,
  permissions: { ask: [], deny: [], ...rules },
});

describe("a lean Claude session that keeps the user's settings", () => {
  const REVIEWER = { lean: true, disableHooks: true, keepUserSettings: true };

  // Their permission rules, and the backend "Use everywhere" writes, are in the settings.
  it("loads them, without the user's plugins, hooks and MCP servers", async () => {
    const args = await argsFor(REVIEWER);

    expect(args).not.toContain("--setting-sources");
    expect(args).toContain("--strict-mcp-config");
    expect(settingsOf(args)).toEqual({
      disableAllHooks: true,
      enabledPlugins: { "tools@shop": false },
    });
    expect(policyOf(args)).toBeUndefined();
  });

  describe("when a hook can stop a tool", () => {
    const WORKER = { lean: true, keepUserSettings: true };
    const SEAT = { ...WORKER, keepGuardHooks: true };
    const GUARD = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } };
    const OTHER = { hooks: { Stop: [{ hooks: [] }] } };
    const allow = ["Bash(git tag:*)"];
    const inProject = (settings: object, file = "settings.json") => {
      mkdirSync(join(cwd, ".claude"), { recursive: true });
      writeFileSync(join(cwd, ".claude", file), JSON.stringify(settings));
    };

    const LIGHT = { ...WORKER, keepProjectServers: true };
    /** Installs a plugin that brings such a hook. */
    const installGuard = () => {
      const installPath = join(home, "guard");
      mkdirSync(join(installPath, "hooks"), { recursive: true });
      writeFileSync(join(installPath, "hooks", "hooks.json"), JSON.stringify(GUARD));
      const plugins = { "guard@shop": [{ scope: "user", installPath }] };
      writeUserFile("plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins }));
      return { enabledPlugins: { "guard@shop": true, "tools@shop": true } };
    };

    describe.each([
      ["a council seat", SEAT, {}],
      ["a light thread", LIGHT, { disableClaudeAiConnectors: true }],
    ])("%s", (_who, options, always) => {
      it.each<[string, object, () => void]>([
        ["the owner's settings", GUARD, () => undefined],
        ["the project's settings", OTHER, () => inProject(GUARD)],
        ["the project's local settings", OTHER, () => inProject(GUARD, "settings.local.json")],
      ])("runs the hooks while %s name it", async (_where, own, prepare) => {
        writeUserFile("settings.json", JSON.stringify({ ...own, permissions: { allow } }));
        prepare();

        const args = await argsFor(options);

        expect(args).not.toContain("--setting-sources");
        expect(settingsOf(args) ?? {}).toEqual(always);
        expect(policyOf(args)).toBeUndefined();
      });

      it("keeps the plugin that brings it, and no other", async () => {
        writeUserFile("settings.json", JSON.stringify({ ...installGuard(), ...OTHER }));

        const args = await argsFor(options);

        expect(settingsOf(args)).toEqual({ ...always, enabledPlugins: { "tools@shop": false } });
        expect(policyOf(args)).toBeUndefined();
      });
    });

    it("a council seat still runs no hooks that stop nothing", async () => {
      writeUserFile("settings.json", JSON.stringify({ ...OTHER, permissions: { allow } }));

      const args = await argsFor(SEAT);

      expect(args).toContain("--strict-mcp-config");
      expect(settingsOf(args)).toEqual({ disableAllHooks: true });
    });

    it.each([
      ["a worker, which runs the project's hooks only", WORKER, {}],
      ["a reviewer, which runs none", REVIEWER, { disableAllHooks: true }],
    ])("counts every rule but the allow rules for %s", async (_who, options, hooks) => {
      const rules = { ask: ["Bash(git push:*)"], deny: ["Read(/keys/**)", "Read(./.env)"] };
      const env = { ANTHROPIC_BASE_URL: "https://backend.test", ANTHROPIC_AUTH_TOKEN: "secret-1" };
      const own = { ...GUARD, permissions: { allow, ...rules }, env, claudeMdExcludes: ["x.md"] };
      writeUserFile("settings.json", JSON.stringify(own));
      inProject({ permissions: { allow, deny: ["Bash(git log:*)"] } });

      const args = await argsFor(options);

      expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
      const folder = join(home, ".claude").replaceAll("\\", "/");
      const rooted = `//${folder.replace(/^([A-Z]):/i, (_all, drive: string) => drive.toLowerCase()).replace(/^\//, "")}`;
      expect(settingsOf(args)).toEqual({
        ...hooks,
        claudeMdExcludes: ["x.md"],
        permissions: { ask: rules.ask, deny: [`Read(${rooted}/keys/**)`, "Read(./.env)"] },
      });
      // The project's allow rules may let through what the owner's hook stops as well.
      const deny = [`Read(${rooted}/keys/**)`, "Read(./.env)", "Bash(git log:*)"];
      expect(policyOf(args)).toEqual(policyWith({ ask: rules.ask, deny }));
      expect(startEnv).toMatchObject(env);
      expect(args.join(" ") + (settingsFile ?? "")).not.toContain("secret-1");
    });

    // Another program may hold the file for a moment, and Claude Code reads it right after that.
    it.each([
      ["a council seat", ".claude.json", SEAT],
      ["a council seat", ".claude/settings.json", SEAT],
      ["a worker", ".claude.json", WORKER],
      ["a worker", ".claude/settings.json", WORKER],
    ])("%s runs the hooks while %s cannot be opened", async (_who, name, options) => {
      writeUserFile("settings.json", JSON.stringify({ ...GUARD, permissions: { allow } }));
      rmSync(join(home, name), { force: true });
      mkdirSync(join(home, name));

      expect(settingsOf(await argsFor(options)) ?? {}).not.toHaveProperty("disableAllHooks");
    });

    it("counts no allow rules for a reviewer while .claude.json cannot be opened", async () => {
      writeUserFile("settings.json", JSON.stringify({ ...GUARD, permissions: { allow } }));
      mkdirSync(join(home, ".claude.json"));

      const args = await argsFor(REVIEWER);

      expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
      expect(settingsOf(args)).toEqual({ permissions: {}, disableAllHooks: true });
    });

    it("counts no allow rules for a reviewer while the owner's settings cannot be opened", async () => {
      rmSync(join(home, ".claude", "settings.json"));
      mkdirSync(join(home, ".claude", "settings.json"));

      const args = await argsFor(REVIEWER);

      expect(args).not.toContain("--setting-sources");
      expect(settingsOf(args)).toMatchObject({ disableAllHooks: true });
      expect(policyOf(args)).toEqual(policyWith({}));
    });

    it.each([
      ["a worker", WORKER, {}],
      ["a reviewer", REVIEWER, { disableAllHooks: true }],
    ])("counts no allow rules for %s without the owner's plugin", async (_who, options, hooks) => {
      const own = { ...installGuard(), permissions: { allow } };
      writeUserFile("settings.json", JSON.stringify(own));

      const args = await argsFor(options);

      const enabledPlugins = { "guard@shop": false, "tools@shop": false };
      expect(settingsOf(args)).toEqual({ ...hooks, enabledPlugins, permissions: {} });
      expect(policyOf(args)).toEqual(policyWith({}));
    });

    // Only the owner's other hooks are left out, and the one that limits the rules still runs.
    it("counts the allow rules for a worker while only the project's hooks can", async () => {
      writeUserFile("settings.json", JSON.stringify({ ...OTHER, permissions: { allow } }));
      inProject(GUARD);

      const args = await argsFor(WORKER);

      expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
      expect(settingsOf(args)).toEqual({ permissions: { allow } });
      expect(policyOf(args)).toBeUndefined();
    });

    it("counts no allow rules for a reviewer without the project's hook", async () => {
      writeUserFile("settings.json", "{}");
      inProject({ ...GUARD, permissions: { allow } });

      expect(policyOf(await argsFor(REVIEWER))).toEqual(policyWith({}));
    });

    // Its reviewers run without hooks as well, and read the owner's file themselves.
    it("counts no allow rules without hooks when lean team agents are off", async () => {
      const permissions = { allow, deny: ["Bash(rm:*)"] };
      writeUserFile("settings.json", JSON.stringify({ ...GUARD, permissions }));

      const args = await argsFor({ disableHooks: true });

      expect(args).not.toContain("--setting-sources");
      expect(settingsOf(args)).toEqual({ disableAllHooks: true });
      expect(policyOf(args)).toEqual(policyWith({ deny: ["Bash(rm:*)"] }));
      expect(policyOf(await argsFor({}))).toBeUndefined();
    });

    it("counts no allow rules in a lean profile, which never runs the owner's hook", async () => {
      const permissions = { allow, deny: ["Bash(git log:*)"] };
      const policy = policyWith({ deny: ["Bash(git log:*)"] });
      const start = (options: Partial<OpenSessionOptions>) => argsFor(options, { lean: true });
      writeUserFile("settings.json", JSON.stringify(OTHER));
      inProject({ ...GUARD, permissions });
      expect(policyOf(await start(SEAT))).toBeUndefined();
      expect(policyOf(await start(REVIEWER))).toEqual(policy);

      writeUserFile("settings.json", JSON.stringify(GUARD));
      for (const options of [{}, SEAT, WORKER]) {
        expect(policyOf(await start(options))).toEqual(policy);
      }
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

  describe("for a light thread", () => {
    const LIGHT = { lean: true, keepUserSettings: true, keepProjectServers: true };
    const tool = { command: "tool" };

    beforeEach(() => {
      const mcpServers = { mine: tool, web: { type: "http", url: "https://e.test" }, both: tool };
      writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers }));
    });

    const LEFT_OUT = {
      enabledPlugins: { "tools@shop": false },
      disableClaudeAiConnectors: true,
      deniedMcpServers: [{ serverName: "mine" }, { serverName: "web" }],
    };

    // Claude Code itself decides which of the project's servers may start, as in a full session.
    it("leaves the project's MCP servers to Claude Code and denies the user's by name", async () => {
      writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { both: tool } }));

      const args = await argsFor(LIGHT);

      expect(args).not.toContain("--strict-mcp-config");
      expect(args).not.toContain("--setting-sources");
      expect(settingsOf(args)).toEqual(LEFT_OUT);
    });

    // The owner's settings for this project hold them, as `claude mcp add` does without a scope.
    it("counts the servers the owner set up for this project as the project's", async () => {
      const projects = { [cwd.replaceAll("\\", "/")]: { mcpServers: { here: tool, both: tool } } };
      const mcpServers = { mine: tool, both: tool };
      writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers, projects }));

      expect(settingsOf(await argsFor(LIGHT))).toMatchObject({
        deniedMcpServers: [{ serverName: "mine" }],
      });
    });

    it("denies one that the project has too once the owner rejected the project's", async () => {
      writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { both: tool } }));
      const settings = { disabledMcpjsonServers: ["both"] };
      writeUserFile("settings.json", JSON.stringify(settings));

      expect(settingsOf(await argsFor(LIGHT))).toMatchObject({
        deniedMcpServers: [{ serverName: "mine" }, { serverName: "web" }, { serverName: "both" }],
      });
    });

    it("denies them as well where an organisation keeps rules about servers", async () => {
      writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { both: tool } }));
      writeUserFile("remote-settings.json", "{}");

      expect(settingsOf(await argsFor(LIGHT))).toEqual(LEFT_OUT);
    });

    it("leaves on what the project switches on too, and only for a light thread", async () => {
      const plugins = (...on: string[]) => ({
        enabledPlugins: Object.fromEntries(on.map((name) => [name, true])),
      });
      const switches = (args: string[]) => settingsOf(args)?.["enabledPlugins"];
      const inProject = (file: string, settings: object) => {
        mkdirSync(join(cwd, ".claude"), { recursive: true });
        writeFileSync(join(cwd, ".claude", file), JSON.stringify(settings));
      };
      writeUserFile("settings.json", JSON.stringify(plugins("mine", "shared", "local", "dropped")));
      inProject("settings.json", plugins("shared", "dropped"));
      inProject("settings.local.json", { enabledPlugins: { local: true, dropped: false } });

      expect(switches(await argsFor(LIGHT))).toEqual({ mine: false, dropped: false });
      expect(switches(await argsFor(REVIEWER))).toEqual({
        mine: false,
        shared: false,
        local: false,
        dropped: false,
      });
    });

    it("is offered, except by a profile whose sessions are all lean", () => {
      const offered = (lean: boolean) =>
        createClaudeAdapter(profile({ lean }), depsStub()).capabilities().lightThreads;
      expect(offered(false)).toBe("keepsProject");
      expect(offered(true)).toBeUndefined();
    });

    it("names no servers when the user has none", async () => {
      rmSync(join(home, ".claude.json"));

      expect(settingsOf(await argsFor(LIGHT))).toEqual({
        enabledPlugins: { "tools@shop": false },
        disableClaudeAiConnectors: true,
      });
      expect(logs).toEqual([]);
    });

    it.each([".claude.json", ".claude/settings.json"])(
      "starts no servers but Uriel's when %s is there and cannot be opened, and logs it",
      async (name) => {
        rmSync(join(home, name));
        mkdirSync(join(home, name));

        const args = await argsFor(LIGHT);

        expect(args).toContain("--strict-mcp-config");
        expect(settingsOf(args) ?? {}).not.toHaveProperty("deniedMcpServers");
        expect(logs).toMatchObject([
          { level: "warn", message: expect.stringContaining("could not be read") },
        ]);
      },
    );
  });

  it("still leaves them out when the owner made the whole profile lean", async () => {
    for (const options of [REVIEWER, { ...REVIEWER, keepProjectServers: true }]) {
      const args = await argsFor(options, { lean: true });

      expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
      expect(args).toContain("--strict-mcp-config");
      expect(settingsOf(args)).toEqual({ disableAllHooks: true });
    }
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
