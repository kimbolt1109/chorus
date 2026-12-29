import type { OpenSessionOptions } from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  objectIn,
  readFilesBesideRules,
  type ClaudeConfigFiles,
  type JsonObject,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { userServerNames } from "@/infrastructure/providers/claudeMcp/claudeOwnedServers.js";

import { readGuardHooks } from "./claudeGuardHooks.js";
import {
  policyWithoutAllowRules,
  standInFor,
  type StandInSettings,
} from "./claudeStandInSettings.js";
import { hasUserHooks, readUserPlugins } from "./claudeUserSettings.js";
import { readUserSkills } from "./claudeUserSkills.js";

/** What a lean session that reads the user's settings turns off of what comes with them. */
export interface KeptSettings {
  plugins: readonly string[];
  skills: readonly string[];
  /** Claude Code can only turn off all hooks, so the project's go with the user's. */
  hooksOff: boolean;
  /** Takes the place of the user's settings file where only their hooks have to be left out. */
  standIn?: StandInSettings;
  /**
   * The user's own MCP servers, when the session still gets the project's. Those are left to Claude
   * Code, which knows the ones the owner rejected; without this it gets no server but Uriel's, as
   * when the files that name the user's servers and plugins cannot be opened.
   */
  servers?: readonly string[];
}

export interface LaunchSettings {
  /** Absent for a session that reads all of the user's settings, or none of them. */
  kept?: KeptSettings;
  /**
   * Set where a hook that can stop a tool is left out. What an allow rule lets through may be just
   * what that hook stops, so no allow rule counts there, whichever file it is in.
   */
  policy?: JsonObject;
}

export interface SessionKind {
  isLean: boolean;
  keepsUserSettings: boolean;
  /** A light thread, which keeps the project's MCP servers and plugins. */
  isLight: boolean;
}

export async function readLaunchSettings(
  env: AdapterDeps["env"],
  options: Pick<OpenSessionOptions, "cwd" | "disableHooks" | "keepGuardHooks">,
  { isLean, keepsUserSettings, isLight }: SessionKind,
): Promise<LaunchSettings> {
  const disableHooks = options.disableHooks === true;
  if (!isLean && !disableHooks) return {};
  const [files, named] = await Promise.all([
    readFilesBesideRules(options.cwd, env),
    readUserPlugins(env),
  ]);
  const guards = await readGuardHooks(files);
  const hasGuard = guards.inUserSettings || guards.inProjectSettings || guards.plugins.length > 0;
  // What a file says that cannot be opened now may still count once Claude Code opens it.
  const mayHaveGuard = hasGuard || !files.areSettingsKnown;
  const theirs = keepsUserSettings && !isLight ? new Set<string>() : projectPlugins(files);
  const plugins = named.filter((name) => !theirs.has(name));
  const losesOwnGuard =
    guards.inUserSettings || guards.plugins.some((name) => plugins.includes(name));

  if (!keepsUserSettings) {
    const losesGuard = disableHooks ? hasGuard : losesOwnGuard;
    return losesGuard || !files.areSettingsKnown ? { policy: policyFor(files, !isLean) } : {};
  }
  const [skills, hasHooks] = await Promise.all([
    readUserSkills(env, options.cwd),
    hasUserHooks(env),
  ]);
  const servers = isLight && files.isComplete ? { servers: userServerNames(files) } : {};
  const kept = { plugins, skills, hooksOff: disableHooks || hasHooks, ...servers };
  if (!mayHaveGuard) return { kept };
  const keepsGuards = isLight || options.keepGuardHooks === true || !files.areSettingsKnown;
  if (keepsGuards && !disableHooks) {
    const others = plugins.filter((name) => !guards.plugins.includes(name));
    return { kept: { ...kept, plugins: others, hooksOff: false } };
  }
  const losesGuard = disableHooks || losesOwnGuard;
  if (!losesGuard && !hasHooks) return { kept };
  const policy = losesGuard ? { policy: policyFor(files, true) } : {};
  // Without the user's file a light thread loses the project's servers, and nothing stands in for a
  // file that could not be read.
  if (isLight || !files.areSettingsKnown) return { kept, ...policy };
  const standIn = standInFor(files.userSettings, files.configDir, { withAllowRules: !losesGuard });
  // Their skills and hooks go with the file, so the project's hooks can run.
  return { kept: { plugins, skills: [], hooksOff: disableHooks, standIn }, ...policy };
}

function policyFor(files: ClaudeConfigFiles, withUserRules: boolean): JsonObject {
  return policyWithoutAllowRules([
    ...(withUserRules ? [{ settings: files.userSettings, folder: files.configDir }] : []),
    ...files.projectSettings.map((settings) => ({ settings, folder: files.folder })),
    { settings: files.mainLocalSettings, folder: files.projectRoot },
  ]);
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
