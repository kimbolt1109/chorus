import {
  objectIn,
  type Environment,
  type JsonObject,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import { settingsEnv } from "@/infrastructure/providers/claudeMcp/claudeServerEnv.js";

/** The user's settings for a session that does not read their file. */
export interface StandInSettings {
  settings: JsonObject;
  /** For the process, so that the token of a backend is in no file and on no command line. */
  env: Environment;
}

/** `env` goes to the process; the others are what a lean session leaves out. */
const LEFT_OUT = new Set(["env", "hooks", "enabledPlugins", "extraKnownMarketplaces"]);
/** The tools whose rules name files, where one leading slash means the folder of the settings. */
const ROOTED_RULE = /^(Read|Edit|Write|NotebookEdit|Glob|Grep)\(\/(?!\/)/;

/**
 * Whether a hook may refuse a tool that an allow rule lets through. Claude Code 2.1.358 asks only
 * PreToolUse hooks about such a tool, and no PermissionRequest hook.
 */
export function canStopTools(settings: JsonObject): boolean {
  const entries = objectIn(settings, "hooks")["PreToolUse"];
  return entries !== undefined && (!Array.isArray(entries) || entries.length > 0);
}

/**
 * Claude Code adds the allow rules of every settings file it reads and has no switch for only the
 * user's hooks. So without these hooks their file is not read at all, and this takes its place.
 */
export function withoutAllowRules(userSettings: JsonObject, configDir: string): StandInSettings {
  const kept = Object.entries(userSettings).filter(([name]) => !LEFT_OUT.has(name));
  const lists = Object.entries(objectIn(userSettings, "permissions")).filter(
    ([name]) => name !== "allow",
  );
  const folder = rulePath(configDir);
  const anchored = (rule: unknown): unknown =>
    typeof rule === "string"
      ? rule.replace(ROOTED_RULE, (_all, tool) => `${tool}(${folder}/`)
      : rule;
  const permissions = Object.fromEntries(
    lists.map(([name, value]) => [name, Array.isArray(value) ? value.map(anchored) : value]),
  );
  return {
    settings: { ...Object.fromEntries(kept), permissions },
    env: settingsEnv(userSettings),
  };
}

/** An absolute path as a rule wants it: `//c/Users/me/.claude` for `C:\Users\me\.claude`. */
function rulePath(path: string): string {
  const slashes = path.replaceAll("\\", "/").replace(/^\//, "");
  return `//${slashes.replace(/^[A-Za-z](?=:)/, (drive) => drive.toLowerCase()).replace(":", "")}`;
}
