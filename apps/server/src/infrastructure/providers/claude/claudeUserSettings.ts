import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { readEnv } from "@/infrastructure/process/findExecutable.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { parseJsonFile } from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";

/** The folder of the user's Claude Code settings, skills and commands. */
export function claudeConfigDir(
  env: AdapterDeps["env"],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const home = readEnv(env, platform === "win32" ? "USERPROFILE" : "HOME", platform);
  return readEnv(env, "CLAUDE_CONFIG_DIR", platform) || (home ? join(home, ".claude") : undefined);
}

/**
 * The names of the plugins in the user's Claude Code settings. None when they cannot be read: the
 * session is then only heavier, because its hooks and MCP servers are turned off without names.
 */
export async function readUserPlugins(
  env: AdapterDeps["env"],
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const settings = await readSettings(env, platform);
  const plugins = isRecord(settings) ? settings.enabledPlugins : undefined;
  return isRecord(plugins) ? Object.keys(plugins) : [];
}

/** Whether the user's settings name hooks. True as well when they are there and cannot be read. */
export async function hasUserHooks(
  env: AdapterDeps["env"],
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const settings = await readSettings(env, platform);
  if (settings === UNREADABLE) return true;
  const hooks = isRecord(settings) ? settings.hooks : undefined;
  if (!isRecord(hooks)) return false;
  return Object.values(hooks).some((entries) => !Array.isArray(entries) || entries.length > 0);
}

const UNREADABLE = Symbol("unreadable settings");

/** Undefined without a settings file. */
async function readSettings(env: AdapterDeps["env"], platform: NodeJS.Platform): Promise<unknown> {
  const configDir = claudeConfigDir(env, platform);
  if (configDir === undefined) return undefined;
  try {
    return parseJsonFile(await readFile(join(configDir, "settings.json")));
  } catch (error) {
    const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
    return isMissing ? undefined : UNREADABLE;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
