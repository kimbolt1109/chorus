import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { readEnv } from "@/infrastructure/process/findExecutable.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

/**
 * The names of the plugins in the user's Claude Code settings. None when they cannot be read: the
 * session is then only heavier, because its hooks and MCP servers are turned off without names.
 */
export async function readUserPlugins(
  env: AdapterDeps["env"],
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const home = readEnv(env, platform === "win32" ? "USERPROFILE" : "HOME", platform);
  const configDir =
    readEnv(env, "CLAUDE_CONFIG_DIR", platform) || (home ? join(home, ".claude") : undefined);
  if (configDir === undefined) return [];
  try {
    const settings: unknown = JSON.parse(await readFile(join(configDir, "settings.json"), "utf8"));
    const plugins = isRecord(settings) ? settings.enabledPlugins : undefined;
    return isRecord(plugins) ? Object.keys(plugins) : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
