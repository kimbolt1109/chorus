import { join } from "node:path";

import {
  isObject,
  objectIn,
  openJsonObject,
  type ClaudeConfigFiles,
  type JsonObject,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { bringsGuardHook } from "@/infrastructure/providers/guardHookFiles.js";

/** Where a full session would get the hooks from that can stop a tool. */
export interface GuardHooks {
  inUserSettings: boolean;
  inProjectSettings: boolean;
  /** The names of the plugins that bring one and are switched on, by the user or the project. */
  plugins: readonly string[];
}

export async function readGuardHooks(files: ClaudeConfigFiles): Promise<GuardHooks> {
  return {
    inUserSettings: canStopTools(files.userSettings),
    inProjectSettings: [...files.projectSettings, files.mainLocalSettings].some(canStopTools),
    plugins: await guardPlugins(files),
  };
}

/**
 * Whether a hook may refuse a tool that an allow rule lets through. Claude Code 2.1.358 asks only
 * PreToolUse hooks about such a tool, and no PermissionRequest hook.
 */
export function canStopTools(settings: JsonObject): boolean {
  const entries = objectIn(settings, "hooks")["PreToolUse"];
  return entries !== undefined && (!Array.isArray(entries) || entries.length > 0);
}

async function guardPlugins(files: ClaudeConfigFiles): Promise<string[]> {
  const switches = [files.userSettings, ...files.projectSettings].map((settings) =>
    objectIn(settings, "enabledPlugins"),
  );
  const effective = Object.entries(Object.assign({}, ...switches) as JsonObject);
  const names = effective.filter(([, isOn]) => isOn !== false).map(([name]) => name);
  if (names.length === 0) return [];
  const list = await openJsonObject(join(files.configDir, "plugins", "installed_plugins.json"));
  if (list === null) return names;
  const installed = objectIn(list, "plugins");
  const brings = await Promise.all(names.map((name) => anyBringsGuard(installed[name])));
  return names.filter((_name, index) => brings[index]);
}

/** A plugin can be installed once for the user and again for a project. */
async function anyBringsGuard(installations: unknown): Promise<boolean> {
  const folders = [installations].flat().flatMap((installation) => {
    const path = isObject(installation) ? installation["installPath"] : undefined;
    return typeof path === "string" ? [path] : [];
  });
  const manifest = join(".claude-plugin", "plugin.json");
  const brings = await Promise.all(folders.map((folder) => bringsGuardHook(folder, manifest)));
  return brings.includes(true);
}
