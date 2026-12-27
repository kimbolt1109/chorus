import type { OpenSessionOptions } from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  objectIn,
  readFilesBesideRules,
  type ClaudeConfigFiles,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { userServerNames } from "@/infrastructure/providers/claudeMcp/claudeOwnedServers.js";

import { canStopTools, withoutAllowRules, type StandInSettings } from "./claudeStandInSettings.js";
import { hasUserHooks, readUserPlugins } from "./claudeUserSettings.js";
import { readUserSkills } from "./claudeUserSkills.js";

/** What a lean session that reads the user's settings turns off of what comes with them. */
export interface KeptSettings {
  plugins: readonly string[];
  skills: readonly string[];
  /** Claude Code can only turn off all hooks, so the project's go with the user's. */
  hooksOff: boolean;
  /**
   * Takes the place of the user's settings file where a hook that can stop a tool is left out: what
   * their allow rules let through may be just what that hook stops, so those do not count then.
   */
  standIn?: StandInSettings;
  /**
   * The user's own MCP servers, when the session still gets the project's. Those are left to Claude
   * Code, which knows the ones the owner rejected; without this it gets no server but Uriel's, as
   * when the files that name the user's servers and plugins cannot be opened.
   */
  servers?: readonly string[];
}

export async function readKeptSettings(
  env: AdapterDeps["env"],
  options: Pick<OpenSessionOptions, "cwd" | "disableHooks" | "keepGuardHooks">,
  isLight: boolean,
): Promise<KeptSettings> {
  const [plugins, skills, hasHooks, files] = await Promise.all([
    readUserPlugins(env),
    readUserSkills(env, options.cwd),
    hasUserHooks(env),
    readFilesBesideRules(options.cwd, env),
  ]);
  const disableHooks = options.disableHooks === true;
  const hasGuard = [files.userSettings, ...files.projectSettings].some(canStopTools);
  const keepsHooks =
    (hasGuard && options.keepGuardHooks === true) ||
    // What a file says that cannot be opened now may still count once Claude Code opens it.
    (!isLight && !files.isComplete);
  const hooksOff = disableHooks || (hasHooks && !keepsHooks);
  if (isLight) {
    // The owner chose this for the thread, and the switch says that their hooks are left out.
    const theirs = projectPlugins(files);
    return {
      plugins: plugins.filter((name) => !theirs.has(name)),
      skills,
      hooksOff,
      ...(files.isComplete ? { servers: userServerNames(files) } : {}),
    };
  }
  if (!hooksOff || !hasGuard) return { plugins, skills, hooksOff };
  const standIn = withoutAllowRules(files.userSettings, files.configDir);
  // Their skills and hooks go with the file, so the project's hooks can run.
  return { plugins, skills: [], hooksOff: disableHooks, standIn };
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
    ...kept?.standIn?.settings,
    ...(kept?.servers === undefined ? {} : { disableClaudeAiConnectors: true }),
    // Claude Code adds these to the lists of every other settings file and lets none of them go.
    ...(kept?.servers === undefined || kept.servers.length === 0
      ? {}
      : { deniedMcpServers: kept.servers.map((serverName) => ({ serverName })) }),
    ...(disableHooks || kept?.hooksOff === true ? { disableAllHooks: true } : {}),
    ...(kept === undefined || kept.plugins.length === 0
      ? {}
      : { enabledPlugins: Object.fromEntries(kept.plugins.map((name) => [name, false])) }),
    ...(kept === undefined || kept.skills.length === 0
      ? {}
      : { skillOverrides: Object.fromEntries(kept.skills.map((name) => [name, "off"])) }),
  };
  return Object.keys(overrides).length === 0 ? null : JSON.stringify(overrides);
}
