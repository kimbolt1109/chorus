import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  objectIn,
  readFilesBesideRules,
  type ClaudeConfigFiles,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { userServerNames } from "@/infrastructure/providers/claudeMcp/claudeOwnedServers.js";

import { hasUserHooks, readUserPlugins } from "./claudeUserSettings.js";
import { readUserSkills } from "./claudeUserSkills.js";

/** What a lean session that reads the user's settings turns off of what comes with them. */
export interface KeptSettings {
  plugins: readonly string[];
  skills: readonly string[];
  /** Claude Code can only turn off all hooks, so the project's go with the user's. */
  hasHooks: boolean;
  /**
   * The user's own MCP servers, when the session still gets the project's. Those are left to Claude
   * Code, which knows the ones the owner rejected; without this it gets no server but Uriel's, as
   * when the files that name the user's servers and plugins cannot be opened.
   */
  servers?: readonly string[];
}

export async function readKeptSettings(
  env: AdapterDeps["env"],
  cwd: string,
  keepsProjectServers: boolean,
): Promise<KeptSettings> {
  const [plugins, skills, hasHooks, files] = await Promise.all([
    readUserPlugins(env),
    readUserSkills(env, cwd),
    hasUserHooks(env),
    keepsProjectServers ? readFilesBesideRules(cwd, env) : null,
  ]);
  const theirs = files === null ? new Set() : projectPlugins(files);
  return {
    plugins: plugins.filter((name) => !theirs.has(name)),
    skills,
    hasHooks,
    ...(files?.isComplete === true ? { servers: userServerNames(files) } : {}),
  };
}

/** The plugins the project itself switches on, where its local settings count above the shared ones. */
function projectPlugins({ projectSettings }: ClaudeConfigFiles): ReadonlySet<string> {
  const switches = projectSettings.map((settings) => objectIn(settings, "enabledPlugins"));
  const effective = Object.entries(Object.assign({}, ...switches) as Record<string, unknown>);
  return new Set(effective.filter(([, isOn]) => isOn === true).map(([name]) => name));
}

/** Command-line settings win over the user's and the project's, so what they turn off stays off. */
export function settingsOverrides(disableHooks: boolean, kept?: KeptSettings): string | null {
  const overrides = {
    ...(kept?.servers === undefined ? {} : { disableClaudeAiConnectors: true }),
    // Claude Code adds these to the lists of every other settings file and lets none of them go.
    ...(kept?.servers === undefined || kept.servers.length === 0
      ? {}
      : { deniedMcpServers: kept.servers.map((serverName) => ({ serverName })) }),
    ...(disableHooks || kept?.hasHooks === true ? { disableAllHooks: true } : {}),
    ...(kept === undefined || kept.plugins.length === 0
      ? {}
      : { enabledPlugins: Object.fromEntries(kept.plugins.map((name) => [name, false])) }),
    ...(kept === undefined || kept.skills.length === 0
      ? {}
      : { skillOverrides: Object.fromEntries(kept.skills.map((name) => [name, "off"])) }),
  };
  return Object.keys(overrides).length === 0 ? null : JSON.stringify(overrides);
}
