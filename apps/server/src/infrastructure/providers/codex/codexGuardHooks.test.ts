import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

import { onlyOwnerGuardHooks, readCodexGuardHooks } from "./codexGuardHooks.js";

const GUARD = '{"hooks":{"PreToolUse":[{"hooks":[]}]}}';
const OTHER = '{"hooks":{"Stop":[{"hooks":[]}]}}';

function put(path: string, text = ""): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function repository(): string {
  const root = createTempDir("chorus-codex-");
  mkdirSync(join(root, ".git"));
  return root;
}

describe("readCodexGuardHooks", () => {
  const NONE = { owner: false, plugins: false, project: false };
  let home: string;
  let root: string;

  beforeEach(() => {
    home = createTempDir("chorus-codex-");
    root = repository();
  });
  afterEach(removeTempDirs);
  const read = (cwd = root) => readCodexGuardHooks({ CODEX_HOME: home }, cwd);

  it("finds one in every file Codex takes hooks from, and says whose it is", async () => {
    const inner = join(root, "app");
    mkdirSync(inner);
    put(join(home, "hooks.json"), OTHER);
    put(join(home, "config.toml"), "[features]\nhooks = true\n");
    expect(await read(inner)).toEqual(NONE);

    put(join(root, ".codex", "hooks.json"), GUARD);
    expect(await read(inner)).toEqual({ ...NONE, project: true });
    expect(await read(repository())).toEqual(NONE);
    put(join(home, "config.toml"), "[[hooks.PreToolUse]]\n");
    expect(await read(repository())).toEqual({ ...NONE, owner: true });
    put(join(home, "config.toml"));
    put(join(home, "hooks.json"), GUARD);
    expect(await read(repository())).toEqual({ ...NONE, owner: true });
  });

  // Codex 0.180.0 runs these there, and none that only the worktree has.
  it("finds the main repository's for a folder in a worktree", async () => {
    const worktree = createTempDir("chorus-codex-");
    const gitDir = join(root, ".git", "worktrees", "one");
    put(join(gitDir, "commondir"), "../..\n");
    put(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    mkdirSync(join(worktree, "app"));
    put(join(root, "app", ".codex", "hooks.json"), GUARD);

    expect(await read(join(worktree, "app"))).toEqual({ ...NONE, project: true });
    expect(await read(worktree)).toEqual(NONE);
  });

  it("finds one that an installed plugin brings", async () => {
    const plugin = (name: string) => join(home, "plugins", "cache", "shop", name, "1.0.0");
    put(join(plugin("tools"), "hooks", "hooks.json"), OTHER);
    expect(await read()).toEqual(NONE);

    put(join(plugin("guard"), "hooks", "hooks.json"), GUARD);
    expect(await read()).toEqual({ ...NONE, plugins: true });
  });

  it("counts a file that cannot be opened as one", async () => {
    mkdirSync(join(home, "hooks.json"));

    expect(await read()).toEqual({ ...NONE, owner: true });
  });
});

describe("onlyOwnerGuardHooks", () => {
  const hook = (key: string, source: string, eventName = "preToolUse") => ({
    key,
    source,
    eventName,
    enabled: true,
  });

  it("turns off the project's hooks and those that stop no tool", () => {
    const hooks = [
      hook("mine", "user"),
      hook("mine:stop", "user", "stop"),
      hook("theirs", "project"),
      hook("plugin", "plugin"),
    ];

    expect(onlyOwnerGuardHooks({ data: [{ cwd: "C:/repo", hooks, errors: [] }] })).toEqual({
      hooks: { state: { "mine:stop": { enabled: false }, theirs: { enabled: false } } },
    });
  });

  it.each([[undefined], [{ hooks: [] }], [{ data: [{ hooks: [{ key: "x" }] }] }]])(
    "says nothing when Codex did not name its hooks, as in %j",
    (answer) => {
      expect(onlyOwnerGuardHooks(answer)).toBeNull();
    },
  );
});
