import { readEnv } from "@/infrastructure/process/findExecutable.js";

import {
  objectIn,
  type ClaudeConfigFiles,
  type Environment,
  type JsonObject,
} from "./claudeConfigFiles.js";

/** Later layers win; on Windows also over a name that is written differently. */
export function mergeEnv(platform: NodeJS.Platform, ...layers: Environment[]): Environment {
  const merged: Environment = {};
  const names = new Map<string, string>();
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      const key = platform === "win32" ? name.toUpperCase() : name;
      const earlier = names.get(key);
      if (earlier !== undefined) delete merged[earlier];
      names.set(key, name);
      merged[name] = value;
    }
  }
  return merged;
}

/** The variables a settings file sets for Claude Code, which every program it starts inherits. */
export function settingsEnv(settings: JsonObject): Environment {
  return Object.fromEntries(
    Object.entries(objectIn(settings, "env")).flatMap(([name, value]) =>
      typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? [[name, String(value)]]
        : [],
    ),
  );
}

/** What Claude Code itself runs with; without the project's settings for a shared server. */
export function claudeProcessEnv(
  files: ClaudeConfigFiles,
  env: Environment,
  withProject: boolean,
  platform: NodeJS.Platform,
): Environment {
  const project = withProject ? files.projectSettings.map(settingsEnv) : [];
  return mergeEnv(platform, env, settingsEnv(files.userSettings), ...project);
}

/**
 * Fills in `${NAME}` and `${NAME:-default}` as Claude Code does in the entry of an MCP server. A
 * name that is not set and has no default stays as it is written.
 */
export function expandVariables(text: string, env: Environment, platform: NodeJS.Platform): string {
  return text.replace(/\$\{([^}]+)\}/g, (written, inside: string) => {
    const split = inside.indexOf(":-");
    const name = split < 0 ? inside : inside.slice(0, split);
    return readEnv(env, name, platform) ?? (split < 0 ? written : inside.slice(split + 2));
  });
}

/**
 * Whether a request to this computer would go to a proxy, which cannot reach Uriel and would see the
 * session's token. Claude Code uses a proxy for https also for a plain http address.
 */
export function sendsLoopbackToProxy(env: Environment, platform: NodeJS.Platform): boolean {
  const read = (name: string) =>
    readEnv(env, name, platform) || readEnv(env, name.toLowerCase(), platform);
  if (!["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"].some(read)) return false;
  const exceptions = (read("NO_PROXY") ?? "").split(/[\s,]+/);
  return !exceptions.some((host) => host === "*" || host === "127.0.0.1" || host === "127.0.0.0/8");
}

/**
 * Whether Claude Code starts MCP servers in a way that Uriel does not copy: without the owner's keys
 * and other variables, or through a program the owner put before every command.
 */
export function startsServersInItsOwnWay(env: Environment, platform: NodeJS.Platform): boolean {
  const read = (name: string) => readEnv(env, name, platform)?.trim() ?? "";
  const hidesVariables = ["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB", "CLAUDE_CODE_MCP_ALLOWLIST_ENV"].some(
    (name) => !/^(0|false|no|off)?$/i.test(read(name)),
  );
  return hidesVariables || read("CLAUDE_CODE_SHELL_PREFIX") !== "";
}
