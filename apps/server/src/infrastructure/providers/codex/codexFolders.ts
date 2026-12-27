import { existsSync, readFileSync, statSync } from "node:fs";
import { platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

type Environment = AdapterDeps["env"];

export function readEnv(env: Environment, key: string): string | undefined {
  if (platform() !== "win32") return env[key];
  return Object.entries(env).find(
    ([name, value]) => name.toUpperCase() === key && value !== undefined,
  )?.[1];
}

function userHome(env: Environment): string | undefined {
  const home = readEnv(env, platform() === "win32" ? "USERPROFILE" : "HOME");
  return home !== undefined && isAbsolute(home) ? home : undefined;
}

/** The environment Codex gets, with a leading `~` in CODEX_HOME written out. */
export function codexEnv(env: Environment): Environment {
  const codexHome = readEnv(env, "CODEX_HOME");
  if (codexHome === undefined || !/^~(?:[\\/]|$)/.test(codexHome)) return env;
  const home = userHome(env);
  if (home === undefined) return env;
  const key =
    Object.keys(env).find((name) =>
      platform() === "win32" ? name.toUpperCase() === "CODEX_HOME" : name === "CODEX_HOME",
    ) ?? "CODEX_HOME";
  return { ...env, [key]: join(home, codexHome.slice(1)) };
}

function codexHome(env: Environment): string {
  return readEnv(codexEnv(env), "CODEX_HOME") ?? join(userHome(env) ?? "", ".codex");
}

/** The folders Codex reads project files from: the repository's root down to `cwd`, or only `cwd`. */
export function projectFolders(cwd: string): string[] {
  const folders = [cwd];
  for (let folder = cwd; ;) {
    if (existsSync(join(folder, ".git"))) return folders.reverse();
    const parent = dirname(folder);
    if (parent === folder) return [cwd];
    folders.push(parent);
    folder = parent;
  }
}

/** Whether the project has rules for Claude and none that Codex reads by itself. */
export function hasOnlyClaudeRules(cwd: string): boolean {
  const folders = projectFolders(cwd);
  const has = (name: string) => folders.some((folder) => existsSync(join(folder, name)));
  return has("CLAUDE.md") && !has("AGENTS.md") && !has("AGENTS.override.md");
}

/**
 * Names the configuration a session in `cwd` starts with, so that what was read for one folder is
 * known for the next: every folder without Codex files of its own shares the owner's. A folder
 * with such files stands for itself, because Codex obeys them only where the owner trusts them,
 * and it refuses to start when told to turn off a server it does not know (seen on 0.180.0).
 */
export function configurationKey(env: Environment, cwd: string): string {
  const home = codexHome(env);
  const own = projectFolders(cwd)
    .map((folder) => fileStamp(join(folder, ".codex", "config.toml")))
    .filter((stamp) => stamp !== null);
  const parts = [fileStamp(join(home, "config.toml")), ...(own.length === 0 ? [] : [cwd, ...own])];
  return JSON.stringify(parts);
}

/**
 * Whether the owner's or the project's files name a hook that Codex asks before a tool. Yes as well
 * for one that is off or not trusted: that only leaves hooks on which could have been off.
 */
export function mayHaveGuardHook(env: Environment, cwd: string): boolean {
  const folders = [codexHome(env), ...projectFolders(cwd).map((folder) => join(folder, ".codex"))];
  return folders
    .flatMap((folder) => [join(folder, "hooks.json"), join(folder, "config.toml")])
    .some((path) => existsSync(path) && readFileSync(path, "utf8").includes("PreToolUse"));
}

function fileStamp(path: string): string | null {
  const stats = statSync(path, { throwIfNoEntry: false });
  return stats === undefined ? null : `${path}:${stats.mtimeMs}:${stats.size}`;
}
