import { readdir } from "node:fs/promises";
import { join } from "node:path";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  claudeHome,
  foldersWithProjectSkills,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";

import { claudeConfigDir } from "./claudeUserSettings.js";

/**
 * The names of the user's own skills and commands, as `skillOverrides` in the settings wants them: a
 * skill goes by the name of its folder, and `commands/git/sync.md` is `git:sync`. Left out are names
 * that the project around `cwd` uses too, because an override would hide its skill as well.
 */
export async function readUserSkills(
  env: AdapterDeps["env"],
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const configDir = claudeConfigDir(env, platform);
  if (configDir === undefined) return [];
  const folders = await foldersWithProjectSkills(cwd, claudeHome(env, platform));
  const [own = [], ...project] = await Promise.all(
    [configDir, ...folders.map((folder) => join(folder, ".claude"))].map(namesIn),
  );
  const taken = new Set(project.flat());
  return own.filter((name) => !taken.has(name));
}

async function namesIn(folder: string): Promise<string[]> {
  const skills = await entriesOf(join(folder, "skills"));
  const commands = await commandsIn(join(folder, "commands"), "");
  return [...skills.filter((entry) => !entry.isFile()).map((entry) => entry.name), ...commands];
}

async function commandsIn(folder: string, prefix: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await entriesOf(folder)) {
    if (entry.isDirectory()) {
      found.push(...(await commandsIn(join(folder, entry.name), `${prefix}${entry.name}:`)));
    } else if (entry.name.endsWith(".md")) {
      found.push(`${prefix}${entry.name.slice(0, -".md".length)}`);
    }
  }
  return found;
}

function entriesOf(folder: string) {
  return readdir(folder, { withFileTypes: true }).catch(() => []);
}
