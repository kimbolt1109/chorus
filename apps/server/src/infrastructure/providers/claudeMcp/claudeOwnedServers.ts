import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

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
import { claudeProcessEnv, expandVariables, settingsEnv } from "./claudeServerEnv.js";

/** A server's entry with the variables in its command and arguments filled in. */
export interface ClaudeOwnedServer extends Omit<OwnedMcpServer, "launch"> {
  command: string;
  args: string[];
  /** As it is written: only a child that starts gets the values. */
  writtenEnv: Record<string, string>;
  plugin: ClaudePluginServer | null;
  /** Of everything in the project's own files that decides what would run. Never stored. */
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

  const processEnv = claudeProcessEnv(files, env, true, platform);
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

function findServers({ files, plugins }: ReadOwnedServersInput): Found[] {
  const project = projectEntry(files);
  const settings = [files.userSettings, ...files.projectSettings, project];
  const rejected = new Set(settings.flatMap((s) => stringsIn(s, "disabledMcpjsonServers")));
  const off = new Set(stringsIn(project, "disabledMcpServers"));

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
  return [...byName.values()].filter(({ name, entry }) => !off.has(name) && isStdio(entry));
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
    unsupported: unsupportedReason(entry, everything, [command, ...args], files.folder),
    command,
    args,
    writtenEnv: written.env,
    plugin,
    projectDigest: digest([
      files.projectSettings.map(settingsEnv),
      scope === "project" ? everything : null,
      command,
      args,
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

function unsupportedReason(
  entry: JsonObject,
  everything: string,
  words: readonly string[],
  folder: string,
): string | null {
  if (everything.includes("${user_config."))
    return "It uses settings that only its plugin can read.";
  if (Object.keys(entry).some((key) => !KNOWN_SETTINGS.has(key))) {
    return "Its entry has settings that Uriel does not know.";
  }
  if (/[\\/]/.test(words[0] ?? "") && !isAbsolute(words[0] ?? "")) {
    return "Its program is given by a path inside the working folder.";
  }
  return words.some((word) => isInFolder(folder, word)) || runsProjectScript(words)
    ? "Its program is in the project folder, where an agent could change it before it starts."
    : null;
}

/**
 * Whether a word of the command names something in the folder: a file or a folder, a Python module,
 * or a package that npx would take from there.
 */
function isInFolder(folder: string, word: string): boolean {
  if (word === "" || word.startsWith("-") || word.includes("\0")) return false;
  const packageName = /^(?:@[\w.-]+\/)?\w[\w.-]*/.exec(word)?.[0];
  const inPackages =
    packageName === undefined
      ? []
      : [`node_modules/${packageName}`, `node_modules/.bin/${packageName}`];
  return [word, `${word}.py`, ...inPackages].some((candidate) => {
    const path = resolve(folder, candidate);
    const inside = relative(folder, path);
    const isOutside = inside === "" || inside.startsWith("..") || isAbsolute(inside);
    return !isOutside && existsSync(path);
  });
}

function runsProjectScript([command = "", ...args]: readonly string[]): boolean {
  return (
    /(^|[\\/])(npm|pnpm|yarn|bun)(\.\w+)?$/i.test(command) &&
    args.some((arg) => ["run", "run-script", "start"].includes(arg))
  );
}

function digest(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
