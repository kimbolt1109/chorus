import { stat } from "node:fs/promises";
import { join } from "node:path";

import {
  isObject,
  objectIn,
  type ClaudeConfigFiles,
  type JsonObject,
} from "./claudeConfigFiles.js";

const KEEP_MS = 60 * 60_000;

/** An MCP server that a plugin brings, as the plugin's own files describe it. */
export interface ClaudePluginServer {
  /** `plugin:<plugin>:<server>`, the name Claude Code gives it. */
  name: string;
  entry: unknown;
  /** The plugin's folder and the folder for its data. */
  root: string;
  data: string;
  version: string;
}

/** Runs `claude plugin list --json` in a folder; null when it fails. */
export type ListPlugins = (folder: string) => Promise<string | null>;

/**
 * The MCP servers of the plugins that are switched on. Claude Code itself is asked, because a plugin
 * can bring them in several ways and may be read from its marketplace's folder instead of its own.
 * The answer is kept while the plugin settings stay the same, since asking takes a second or two.
 */
export class ClaudePluginServers {
  private known: {
    key: string;
    until: number;
    servers: Promise<ClaudePluginServer[] | null>;
  } | null = null;

  constructor(
    private readonly listPlugins: ListPlugins,
    private readonly now: () => number = Date.now,
  ) {}

  /** Null when Claude Code did not say, so nothing is known about a plugin's servers. */
  async read(files: ClaudeConfigFiles): Promise<ClaudePluginServer[] | null> {
    const switches = [files.userSettings, ...files.projectSettings].map((settings) =>
      objectIn(settings, "enabledPlugins"),
    );
    if (!switches.some((plugins) => Object.values(plugins).some(Boolean))) return [];
    const installed = join(files.configDir, "plugins", "installed_plugins.json");
    const changed = await stat(installed).then(
      ({ mtimeMs }) => mtimeMs,
      () => 0,
    );
    const key = JSON.stringify([files.configDir, changed, switches]);
    if (this.known?.key !== key || this.known.until < this.now()) {
      const servers = this.listPlugins(files.folder).then((text) =>
        text === null ? null : readPluginList(text, files.configDir),
      );
      this.known = { key, until: this.now() + KEEP_MS, servers };
    }
    const servers = await this.known.servers;
    if (servers === null) this.known = null;
    return servers;
  }
}

export function readPluginList(text: string, configDir: string): ClaudePluginServer[] | null {
  let plugins: unknown;
  try {
    plugins = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(plugins)) return null;
  return plugins.filter(isObject).flatMap((plugin) => serversOf(plugin, configDir));
}

function serversOf(plugin: JsonObject, configDir: string): ClaudePluginServer[] {
  const { id, enabled, installPath, readFromFolder, version, mcpServerNamespace } = plugin;
  if (enabled !== true || typeof id !== "string") return [];
  const root = typeof readFromFolder === "string" ? readFromFolder : installPath;
  if (typeof root !== "string") return [];
  const space = typeof mcpServerNamespace === "string" ? mcpServerNamespace : id.split("@")[0];
  return Object.entries(objectIn(plugin, "mcpServers")).map(([server, entry]) => ({
    name: `plugin:${space}:${server}`,
    entry,
    root,
    data: join(configDir, "plugins", "data", id.replace(/[^\w-]/g, "-")),
    version: typeof version === "string" ? version : "",
  }));
}
