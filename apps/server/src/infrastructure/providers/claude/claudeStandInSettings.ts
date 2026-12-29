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
 * Claude Code has no switch for only the user's hooks. Where the project's hooks have to run without
 * them, the user's file is not read at all, and this takes its place.
 */
export function standInFor(
  userSettings: JsonObject,
  configDir: string,
  { withAllowRules }: { withAllowRules: boolean },
): StandInSettings {
  const kept = Object.entries(userSettings).filter(([name]) => !LEFT_OUT.has(name));
  const lists = Object.entries(objectIn(userSettings, "permissions"))
    .filter(([name]) => withAllowRules || name !== "allow")
    .map(([name, value]) => [name, anchoredRules(value, configDir)]);
  return {
    settings: { ...Object.fromEntries(kept), permissions: Object.fromEntries(lists) },
    env: settingsEnv(userSettings),
  };
}

/** Settings of the user or the project, and the folder that a file rule with one slash starts at. */
export interface RuleSource {
  settings: JsonObject;
  folder: string;
}

/**
 * Policy under which no allow rule counts, whichever file it is in, and the ask and deny rules of
 * `sources` do. Under it Claude Code obeys no rule of any settings file, so it has to repeat them.
 */
export function policyWithoutAllowRules(sources: readonly RuleSource[]): JsonObject {
  const rules = (list: "ask" | "deny") =>
    sources.flatMap(({ settings, folder }) => {
      const own = anchoredRules(objectIn(settings, "permissions")[list], folder);
      return Array.isArray(own) ? own : [];
    });
  return {
    allowManagedPermissionRulesOnly: true,
    permissions: { ask: rules("ask"), deny: rules("deny") },
  };
}

function anchoredRules(list: unknown, folder: string): unknown {
  if (!Array.isArray(list)) return list;
  const root = rulePath(folder);
  return list.map((rule: unknown) =>
    typeof rule === "string" ? rule.replace(ROOTED_RULE, (_all, tool) => `${tool}(${root}/`) : rule,
  );
}

/** An absolute path as a rule wants it: `//c/Users/me/.claude` for `C:\Users\me\.claude`. */
function rulePath(path: string): string {
  const slashes = path.replaceAll("\\", "/").replace(/^\//, "");
  return `//${slashes.replace(/^[A-Za-z](?=:)/, (drive) => drive.toLowerCase()).replace(":", "")}`;
}
