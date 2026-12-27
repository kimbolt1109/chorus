import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import {
  codexEnv,
  configurationKey,
  hasOnlyClaudeRules,
  mayHaveGuardHook,
  projectFolders,
  readEnv,
} from "./codexFolders.js";

function put(folder: string, name: string, text = ""): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), text);
}

function repository(): string {
  const root = createTempDir("chorus-codex-");
  // A git worktree has a file here, not a folder.
  put(root, ".git", "gitdir: elsewhere\n");
  return root;
}

describe("the folders Codex reads", () => {
  afterEach(removeTempDirs);

  it("goes from the repository's root down to the working folder", () => {
    const root = repository();
    const inner = join(root, "apps", "server");
    mkdirSync(inner, { recursive: true });

    expect(projectFolders(inner)).toEqual([root, join(root, "apps"), inner]);
    expect(projectFolders(root)).toEqual([root]);
  });

  it("is only the working folder outside a repository", () => {
    const folder = createTempDir("chorus-codex-");

    expect(projectFolders(folder)).toEqual([folder]);
  });

  it("knows a project with rules for Claude and none for Codex in the folders it reads", () => {
    const root = repository();
    const inner = join(root, "app");
    mkdirSync(inner);
    expect(hasOnlyClaudeRules(inner)).toBe(false);

    put(root, "CLAUDE.md");
    expect(hasOnlyClaudeRules(inner)).toBe(true);
    put(inner, "AGENTS.md");
    expect(hasOnlyClaudeRules(inner)).toBe(false);
    expect(hasOnlyClaudeRules(root)).toBe(true);
    put(root, "AGENTS.override.md");
    expect(hasOnlyClaudeRules(root)).toBe(false);
  });

  it("gives folders without Codex files one key, which follows the owner's configuration", () => {
    const home = createTempDir("chorus-codex-");
    const env = { CODEX_HOME: home };
    const [first, second] = [repository(), repository()];
    const before = configurationKey(env, first);

    expect(configurationKey(env, second)).toBe(before);
    put(home, "config.toml", "[mcp_servers.one]\n");
    expect(configurationKey(env, first)).not.toBe(before);
    expect(configurationKey(env, first)).toBe(configurationKey(env, second));
  });

  it("gives a folder under Codex files of its own a key of its own", () => {
    const env = { CODEX_HOME: createTempDir("chorus-codex-") };
    const [first, second] = [repository(), repository()];
    for (const root of [first, second]) put(join(root, ".codex"), "config.toml");
    const inner = join(first, "apps");
    mkdirSync(inner);

    const keys = [first, inner, second, repository()].map((folder) =>
      configurationKey(env, folder),
    );
    expect(new Set(keys).size).toBe(4);
    put(join(first, ".codex"), "config.toml", "[mcp_servers.one]\n");
    expect(configurationKey(env, first)).not.toBe(keys[0]);
  });

  it("finds a hook that can stop a tool in every file Codex takes hooks from", () => {
    const guard = '{"hooks":{"PreToolUse":[{"hooks":[]}]}}';
    const root = repository();
    const inner = join(root, "app");
    const home = createTempDir("chorus-codex-");
    const env = { CODEX_HOME: home };
    put(home, "hooks.json", '{"hooks":{"Stop":[{"hooks":[]}]}}');
    put(home, "config.toml", "[features]\nhooks = true\n");
    expect(mayHaveGuardHook(env, inner)).toBe(false);

    put(join(root, ".codex"), "hooks.json", guard);
    expect(mayHaveGuardHook(env, inner)).toBe(true);
    expect(mayHaveGuardHook(env, repository())).toBe(false);
    put(home, "config.toml", "[[hooks.PreToolUse]]\n");
    expect(mayHaveGuardHook(env, repository())).toBe(true);
    put(home, "config.toml");
    put(home, "hooks.json", guard);
    expect(mayHaveGuardHook(env, repository())).toBe(true);
  });

  it("writes out a home folder in CODEX_HOME and leaves any other value alone", () => {
    const home = createTempDir("chorus-codex-");
    const env = { HOME: home, USERPROFILE: home };

    expect(readEnv(codexEnv({ ...env, CODEX_HOME: "~/codex" }), "CODEX_HOME")).toBe(
      join(home, "codex"),
    );
    expect(codexEnv({ ...env, CODEX_HOME: "D:/codex" })).toEqual({
      ...env,
      CODEX_HOME: "D:/codex",
    });
  });
});
