import { createHash } from "node:crypto";

import type { McpServerScope } from "@chorus/core";

import type { OwnedMcpServer } from "@/domain/mcpHub/mcpHubPorts.js";

import {
  isObject,
  objectIn,
  stringsIn,
  type ClaudeConfigFiles,
  type Environment,
  type JsonObject,
} from "./claudeConfigFiles.js";
import type { ClaudePluginServer } from "./claudePluginServers.js";
import { claudeProcessEnv, expandVariables, mergeEnv, settingsEnv } from "./claudeServerEnv.js";
import { reasonToStartAtOnce, startSettings } from "./projectPrograms.js";

/** A server's entry with the variables in its command and arguments filled in. */
export interface ClaudeOwnedServer extends Omit<OwnedMcpServer, "launch"> {
  command: string;
  args: string[];
  /** As it is written: only a child that starts gets the values. */
  writtenEnv: Record<string, string>;
  plugin: ClaudePluginServer | null;
  /** Of everything in the project's folder that decides what would run. Never stored. */
  projectDigest: string;
}

export interface ReadOwnedServersInput {
  files: ClaudeConfigFiles;
  plugins: readonly ClaudePluginServer[];
  /** What Uriel starts Claude Code with. */
  env: Environment;
  platform: NodeJS.Platform;
}

interface Found {
  name: string;
  scope: McpServerScope;
  entry: JsonObject;
  plugin: ClaudePluginServer | null;
}

/** Settings of an entry that Claude Code reads for a server of any kind. */
const SHARED_SETTINGS = ["timeout", "alwaysLoad"];
const KNOWN_SETTINGS = new Set(["type", "command", "args", "env", ...SHARED_SETTINGS]);
const IDLE_LIMIT = "CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT";

/**
 * The stdio MCP servers Claude Code would start for a session, read from the same files. Null when
 * the owner keeps lists of allowed or denied servers: those look at the command, which a server
 * that Uriel stands in for no longer has.
 */
export function readOwnedServers(input: ReadOwnedServersInput): ClaudeOwnedServer[] | null {
  const { files, env, platform } = input;
  const settings = [files.userSettings, ...files.projectSettings];
  if (settings.some((s) => "allowedMcpServers" in s || "deniedMcpServers" in s)) return null;

  const processEnv = claudeProcessEnv(files, env, platform);
  const servers = findServers(input).map((found) => describe(found, input, processEnv));
  const starts = servers.map((server) => JSON.stringify([server.command, ...server.args]));
  return servers.map((server, index) => {
    // Claude Code starts equal servers once when a plugin brings one of them. With one of them
    // replaced they would no longer look equal, and the other would start.
    const isTwin = starts.some(
      (start, other) =>
        other !== index &&
        start === starts[index] &&
        (server.plugin !== null || servers[other]?.plugin != null),
    );
    return isTwin && server.unsupported === null
      ? { ...server, unsupported: "A plugin brings the same server a second time." }
      : server;
  });
}

/**
 * The names of the servers, of any kind, that a session would have from the user's own settings. A
 * name the project uses too is the project's, and denying it would take the project's server away.
 */
export function userServerNames(files: ClaudeConfigFiles): string[] {
  const servers = [...serversByName(files, [], projectEntry(files)).values()];
  return servers.filter(({ scope }) => scope === "user").map(({ name }) => name);
}

function findServers({ files, plugins }: ReadOwnedServersInput): Found[] {
  const project = projectEntry(files);
  const off = new Set(stringsIn(project, "disabledMcpServers"));
  const servers = [...serversByName(files, plugins, project).values()];
  return servers.filter(({ name, entry }) => !off.has(name) && isStdio(entry));
}

function serversByName(
  files: ClaudeConfigFiles,
  plugins: readonly ClaudePluginServer[],
  project: JsonObject,
): Map<string, Found> {
  const settings = [files.userSettings, ...files.projectSettings, project];
  const rejected = new Set(settings.flatMap((s) => stringsIn(s, "disabledMcpjsonServers")));

  const byName = new Map<string, Found>();
  const add = (scope: McpServerScope, servers: JsonObject): void => {
    for (const [name, entry] of Object.entries(servers)) {
      if (byName.has(name) || !isObject(entry)) continue;
      byName.set(name, { name, scope, entry, plugin: null });
    }
  };
  // The first one that has the name counts.
  add("local", objectIn(project, "mcpServers"));
  for (const file of files.mcpFiles) {
    const servers = Object.entries(objectIn(file, "mcpServers"));
    add("project", Object.fromEntries(servers.filter(([name]) => !rejected.has(name))));
  }
  add("user", objectIn(files.global, "mcpServers"));
  for (const plugin of plugins) {
    if (byName.has(plugin.name) || !isObject(plugin.entry)) continue;
    byName.set(plugin.name, { name: plugin.name, scope: "plugin", entry: plugin.entry, plugin });
  }
  return byName;
}

/** What `.claude.json` keeps for the project; its paths may differ from ours in case. */
function projectEntry(files: ClaudeConfigFiles): JsonObject {
  const wanted = files.projectRoot.replaceAll("\\", "/").toLowerCase();
  const entries = Object.entries(objectIn(files.global, "projects"))
    .filter(([path]) => path.replaceAll("\\", "/").toLowerCase() === wanted)
    .map(([, entry]) => entry)
    .filter(isObject);
  const lists = (field: string) => entries.flatMap((entry) => stringsIn(entry, field));
  return {
    mcpServers: Object.assign({}, ...entries.map((entry) => objectIn(entry, "mcpServers"))),
    disabledMcpServers: lists("disabledMcpServers"),
    disabledMcpjsonServers: lists("disabledMcpjsonServers"),
  };
}

/** Claude Code leaves out an entry whose arguments or variables are not text. */
function isStdio(entry: JsonObject): boolean {
  const { type, command, args, env } = entry;
  return (
    (type === undefined || type === "stdio") &&
    typeof command === "string" &&
    command !== "" &&
    (args === undefined || (Array.isArray(args) && args.every((arg) => typeof arg === "string"))) &&
    (env === undefined ||
      (isObject(env) && Object.values(env).every((value) => typeof value === "string")))
  );
}

function describe(
  { name, scope, entry, plugin }: Found,
  { files, env, platform }: ReadOwnedServersInput,
  processEnv: Environment,
): ClaudeOwnedServer {
  const written = {
    command: String(entry.command),
    args: stringsIn(entry, "args"),
    env: objectIn(entry, "env") as Record<string, string>,
  };
  const fill = (text: string) =>
    expandVariables(fillPlugin(text, plugin, files.folder), processEnv, platform);
  const command = fill(written.command);
  const args = written.args.map(fill);
  const project = scope === "project" || scope === "local" ? files.projectRoot : null;
  // A second account has a settings folder of its own, and its servers are not the first one's.
  const owner = project ?? files.chosenConfigDir;
  const id = owner === null ? `${scope}:${name}` : `${scope}:${owner}:${name}`;
  const everything = JSON.stringify(written);
  const own = Object.entries(written.env).map(([key, value]) => [key, fill(value)]);
  const start = {
    words: [command, ...args],
    env: mergeEnv(platform, processEnv, Object.fromEntries(own) as Environment),
    platform,
    folders: [files.folder, files.projectRoot],
  };
  return {
    id,
    name,
    scope,
    project,
    hash: digest([
      id,
      written.command,
      written.args,
      Object.keys(written.env).sort(),
      plugin === null ? null : [plugin.root, plugin.version],
    ]),
    place: files.place,
    valuesKey: digest([
      [files.userSettings, ...files.projectSettings].map(settingsEnv),
      own,
      [written.command, ...written.args].map((text) => expandVariables(text, processEnv, platform)),
    ]),
    canShare: project === null && !everything.includes("CLAUDE_PROJECT_DIR"),
    shareKey: digest([
      settingsEnv(files.userSettings),
      Object.values(written.env).map((value) => expandVariables(value, env, platform)),
      command,
      args,
    ]),
    entryOptions: Object.fromEntries(
      SHARED_SETTINGS.filter((key) => key in entry).map((key) => [key, entry[key]]),
    ),
    mayKeepCallsAlive: !("timeout" in entry) && !processEnv[IDLE_LIMIT],
    unsupported:
      unsupportedReason(entry, everything) ?? reasonToStartAtOnce(start, project !== null),
    command,
    args,
    writtenEnv: written.env,
    plugin,
    projectDigest: digest([
      files.projectSettings.map(settingsEnv),
      scope === "project" ? everything : null,
      command,
      args,
      startSettings(files.folder),
    ]),
  };
}

export function fillPlugin(text: string, plugin: ClaudePluginServer | null, folder: string | null) {
  if (plugin === null) return text;
  const slashes = (path: string) => path.replaceAll("\\", "/");
  const filled = text
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", () => slashes(plugin.root))
    .replaceAll("${CLAUDE_PLUGIN_DATA}", () => slashes(plugin.data));
  return folder === null
    ? filled
    : filled.replaceAll("${CLAUDE_PROJECT_DIR}", () => slashes(folder));
}

function unsupportedReason(entry: JsonObject, everything: string): string | null {
  if (everything.includes("${user_config."))
    return "It uses settings that only its plugin can read.";
  return Object.keys(entry).some((key) => !KNOWN_SETTINGS.has(key))
    ? "Its entry has settings that Uriel does not know."
    : null;
}

function digest(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
