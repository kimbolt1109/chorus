import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { hasUserHooks, readUserPlugins } from "./claudeUserSettings.js";
import { readUserSkills } from "./claudeUserSkills.js";

/** What a lean session that reads the user's settings turns off of what comes with them. */
export interface KeptSettings {
  plugins: readonly string[];
  skills: readonly string[];
  /** Claude Code can only turn off all hooks, so the project's go with the user's. */
  hasHooks: boolean;
}

export async function readKeptSettings(
  env: AdapterDeps["env"],
  cwd: string,
): Promise<KeptSettings> {
  const [plugins, skills, hasHooks] = await Promise.all([
    readUserPlugins(env),
    readUserSkills(env, cwd),
    hasUserHooks(env),
  ]);
  return { plugins, skills, hasHooks };
}

/** Command-line settings win over the user's and the project's, so what they turn off stays off. */
export function settingsOverrides(disableHooks: boolean, kept?: KeptSettings): string | null {
  const overrides = {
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
