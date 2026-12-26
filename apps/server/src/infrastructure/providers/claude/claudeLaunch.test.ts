import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type { OpenSessionOptions, ProviderProfile } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  claudeEnv,
  isLeanSession,
  mcpConfig,
  passiveArgs,
  permissionMode,
  prepareSessionArgs,
  resolveClaude,
  sessionArgs,
  sessionEnv,
} from "./claudeLaunch.js";

const PROFILE: ProviderProfile = {
  id: "claude",
  kind: "claude",
  enabled: true,
  label: "Claude",
  binaryPath: null,
  lean: false,
  maxConcurrentSessions: 1,
};

describe("Claude launch configuration", () => {
  it("preserves the auth environment while scrubbing Claude host state and Electron mode", () => {
    expect(
      claudeEnv({
        Path: "working-path",
        CLAUDECODE: "1",
        claude_code_entrypoint: "parent",
        claude_code_session_id: "parent-session",
        CLAUDE_CODE_HOST_SESSION_ID: "host",
        CLAUDE_CODE_CHILD_SESSION: "child",
        CLAUDE_CODE_SESSION_ATTENDED: "1",
        CLAUDE_CODE_MESSAGING_SOCKET: "socket",
        CLAUDE_CODE_MESSAGING_TOKEN: "ambient",
        CLAUDE_CODE_EXECPATH: "parent-exe",
        CLAUDE_CODE_DESKTOP_APP_VERSION: "parent-version",
        CLAUDE_CODE_BRIDGE_SESSION_ID: "bridge",
        CLAUDE_CODE_CHILD_NOTES_DIR: "notes",
        CLAUDE_CODE_OAUTH_TOKEN: "fixture-token",
        CLAUDE_CODE_USE_BEDROCK: "1",
        CLAUDE_CODE_USE_VERTEX: "1",
        CLAUDE_CODE_GIT_BASH_PATH: "fixture-bash.exe",
        CLAUDE_CODE_USER_SETTING: "fixture",
        CLAUDE_EFFORT: "max",
        CLAUDE_PLUGIN_DATA: "",
        CLAUDE_CONFIG_DIR: "redirect",
        CLAUDE_AGENT_SDK_VERSION: "",
        CLAUDE_PID: "42",
        ELECTRON_RUN_AS_NODE: "1",
        ANTHROPIC_API_KEY: "secret",
        ANTHROPIC_AUTH_TOKEN: "secret",
        PROJECT: "fixture",
      }),
    ).toEqual({
      Path: "working-path",
      PROJECT: "fixture",
      CLAUDE_CODE_ENTRYPOINT: "chorus",
      CLAUDE_CONFIG_DIR: "redirect",
      ANTHROPIC_API_KEY: "secret",
      ANTHROPIC_AUTH_TOKEN: "secret",
      CLAUDE_CODE_OAUTH_TOKEN: "fixture-token",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_VERTEX: "1",
      CLAUDE_CODE_GIT_BASH_PATH: "fixture-bash.exe",
      CLAUDE_CODE_USER_SETTING: "fixture",
    });
  });

  it("turns Claude's own notes off when asked, over what the owner's environment says", () => {
    const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0" };

    expect(sessionEnv(env, { disableMemory: true })).toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    });
    expect(sessionEnv(env, {})).toEqual(env);
  });

  it("maps each permission mode and launches a full-access fork with explicit native flags", () => {
    expect(
      ["plan", "ask", "edits", "auto", "full"].map((mode) =>
        permissionMode(mode as OpenSessionOptions["mode"]),
      ),
    ).toEqual(["plan", "default", "acceptEdits", "auto", "bypassPermissions"]);
    const args = sessionArgs(
      {
        cwd: "fixture",
        model: { model: "haiku", effort: "high" },
        mode: "full",
        resume: { nativeSessionId: "native-id", fork: true },
      },
      false,
    );
    expect(args.slice(-10)).toEqual([
      "haiku",
      "--effort",
      "high",
      "--permission-mode",
      "bypassPermissions",
      "--allow-dangerously-skip-permissions",
      "--resume",
      "native-id",
      "--fork-session",
      "--forward-subagent-text",
    ]);
    expect(passiveArgs().slice(-6)).toEqual([
      "--no-session-persistence",
      "--setting-sources",
      "project,local",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
    ]);
  });

  it("combines the profile lean setting with a session lean request, never removing leanness", () => {
    expect(isLeanSession(false, {})).toBe(false);
    expect(isLeanSession(false, { lean: true })).toBe(true);
    expect(isLeanSession(true, {})).toBe(true);
    expect(isLeanSession(true, { lean: false })).toBe(true);
    const args = sessionArgs(
      { cwd: "fixture", model: { model: "haiku" }, mode: "ask" },
      isLeanSession(false, { lean: true }),
    );
    expect(args).toContain("--setting-sources");
    expect(args).toContain("project,local");
    expect(args).toContain("--strict-mcp-config");
  });

  it("turns hooks off when asked, so settings another agent wrote cannot run code", () => {
    const options = { cwd: "fixture", model: { model: "haiku" }, mode: "plan" as const };
    const args = sessionArgs({ ...options, disableHooks: true }, true);
    expect(args[args.indexOf("--settings") + 1]).toBe('{"disableAllHooks":true}');
    expect(sessionArgs(options, true)).not.toContain("--settings");
  });

  it("writes scoped launch files below dataDir and removes them after use", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chorus-claude-launch-"));
    const servers: OpenSessionOptions["mcpServers"] = [
      {
        name: "board",
        transport: "http",
        url: "http://localhost/board",
        headers: { "X-Test": "fixture" },
      },
      {
        name: "tool",
        transport: "stdio",
        command: "node",
        args: ["tool.js"],
        env: { SETTING: "on" },
      },
    ];
    const prompt = "Read the assignment.\n" + "Instructions\n".repeat(4000);
    try {
      const launch = await prepareSessionArgs(
        {
          cwd: dir,
          model: { model: "haiku" },
          mode: "ask",
          systemPromptAppend: prompt,
          mcpServers: servers,
        },
        true,
        dir,
      );
      try {
        const promptPath = launch.args[launch.args.indexOf("--append-system-prompt-file") + 1];
        const mcpPath = launch.args[launch.args.indexOf("--mcp-config") + 1];
        expect(promptPath).toBeDefined();
        expect(mcpPath).toBeDefined();
        if (promptPath === undefined || mcpPath === undefined)
          throw new Error("Expected launch file paths");
        expect(launch.args).toContain("--strict-mcp-config");
        expect(launch.args).not.toContain(prompt);
        expect(await readFile(promptPath, "utf8")).toBe(prompt);
        expect(JSON.parse(await readFile(mcpPath, "utf8"))).toEqual({
          mcpServers: {
            board: {
              type: "http",
              url: "http://localhost/board",
              headers: { "X-Test": "fixture" },
            },
            tool: { type: "stdio", command: "node", args: ["tool.js"], env: { SETTING: "on" } },
          },
        });
        expect(mcpConfig([])).toEqual({ mcpServers: {} });
      } finally {
        await launch.cleanup();
      }
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "win32")(
    "resolves a native executable beside an npm shim without running the shim",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "chorus-claude-exe-"));
      try {
        const invalid = join(dir, "invalid");
        const valid = join(dir, "valid");
        const packageDir = join(valid, "node_modules", "@anthropic-ai", "claude-code", "bin");
        await mkdir(invalid);
        await mkdir(packageDir, { recursive: true });
        await writeFile(join(invalid, "claude.cmd"), "");
        await writeFile(join(valid, "claude.ps1"), "");
        const binary = join(packageDir, "claude.exe");
        await writeFile(binary, "");
        const env = { Path: invalid + delimiter + valid };
        expect(resolveClaude(PROFILE, env)).toBe(binary);
        expect(
          resolveClaude({ ...PROFILE, binaryPath: join(valid, "claude.ps1") }, env),
        ).toBeNull();
        expect(resolveClaude({ ...PROFILE, binaryPath: binary }, env)).toBe(binary);
        const installed = join(valid, "claude.exe");
        await writeFile(installed, "");
        expect(resolveClaude(PROFILE, env)).toBe(installed);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("resolves a POSIX executable under .claude using its metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chorus-claude-posix-"));
    try {
      const local = join(dir, ".claude", "local");
      await mkdir(local, { recursive: true });
      const binary = join(local, "claude");
      await writeFile(binary, "opaque executable contents", { mode: 0o700 });
      const env = { PATH: local };
      expect(resolveClaude(PROFILE, env, "linux")).toBe(binary);
      expect(resolveClaude({ ...PROFILE, binaryPath: binary }, {}, "linux")).toBe(binary);
      const readable = join(dir, "claude");
      await writeFile(readable, "opaque executable contents", { mode: 0o700 });
      expect(resolveClaude({ ...PROFILE, binaryPath: readable }, {}, "linux")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
