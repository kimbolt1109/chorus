import { ConflictError } from "@chorus/core";

import type {
  McpHubEntry,
  McpHubPort,
  McpHubSession,
  McpLaunch,
  McpLaunchTarget,
} from "@/domain/mcpHub/mcpHubPorts.js";
import type { CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import type { Logger } from "@/lib/logger.js";

import {
  claudeHome,
  readClaudeConfigFiles,
  type ClaudeConfigFiles,
  type Environment,
} from "./claudeConfigFiles.js";
import { fillPlugin, readOwnedServers, type ClaudeOwnedServer } from "./claudeOwnedServers.js";
import { ClaudePluginServers, type ClaudePluginServer } from "./claudePluginServers.js";
import {
  claudeProcessEnv,
  expandVariables,
  mergeEnv,
  sendsLoopbackToProxy,
  startsServersInItsOwnWay,
} from "./claudeServerEnv.js";
import { readServerReport, type ReportedServer } from "./claudeServerReport.js";

const PLUGIN_LIST_LIMIT_MS = 15_000;
const PLUGIN_LIST_MAX_LENGTH = 8 * 1024 * 1024;
/** Claude Code connects its servers after it is ready, some of them slowly. */
const LOOK_AFTER_MS = [2_000, 4_000, 8_000, 16_000, 30_000];

export interface ClaudeMcpHandoverDeps {
  hub: McpHubPort;
  spawn(options: SpawnCliOptions): CliProcess;
  logger: Logger;
  platform?: NodeJS.Platform;
  lookAfterMs?: readonly number[];
}

export interface HandoverInput {
  /** The Claude Code program, asked which plugins are on. */
  command: string;
  folder: string;
  /** What the session's Claude Code is started with. */
  env: Environment;
  sessionId(): string | null;
}

export interface McpHandover {
  /** For the session's MCP file, where an entry replaces the owner's of the same name. */
  readonly entries: Readonly<Record<string, McpHubEntry>>;
  /** Looks what Claude Code made of its servers, with `status` for its `mcp_status` request. */
  watch(status: () => Promise<unknown>): void;
  close(): Promise<void>;
}

/**
 * Puts Uriel in the place of the owner's stdio MCP servers in a Claude Code session. An HTTP entry
 * in `--mcp-config` replaces a server of the same name wherever the owner set it up, and leaves
 * everything else as it is (ADR 041).
 */
export class ClaudeMcpHandover {
  private readonly platform: NodeJS.Platform;
  private readonly plugins = new Map<string, ClaudePluginServers>();

  constructor(private readonly deps: ClaudeMcpHandoverDeps) {
    this.platform = deps.platform ?? process.platform;
  }

  /** Null when Claude Code is to start everything itself, as it does without Uriel. */
  async open(input: HandoverInput): Promise<McpHandover | null> {
    if (!this.deps.hub.isOn()) return null;
    try {
      const { folder, env } = input;
      const read = await this.read(input, folder);
      if (read === null || sendsLoopbackToProxy(read.processEnv, this.platform)) return null;
      const servers = read.servers.map((server) => ({
        ...server,
        launch: (target: McpLaunchTarget) => this.launch(server, { ...input, env }, target),
      }));
      const session = await this.deps.hub.openSession(servers, folder);
      return session === null ? null : new SessionHandover(session, servers, this.deps);
    } catch (error) {
      this.deps.logger.warn("the owner's MCP servers could not be read", { error });
      return null;
    }
  }

  /** Asks for the plugins ahead of the first session, which would wait for the answer. */
  async warm(input: HandoverInput): Promise<void> {
    if (!this.deps.hub.isOn()) return;
    const files = await readClaudeConfigFiles(input.folder, input.env, this.platform);
    if (files !== null) await this.pluginsOf(input).read(files);
  }

  private async read(input: HandoverInput, folder: string) {
    const files = await readClaudeConfigFiles(folder, input.env, this.platform);
    if (files === null) return null;
    const plugins = await this.pluginsOf(input).read(files);
    if (plugins === null) return null;
    const { env } = input;
    const servers = readOwnedServers({ files, plugins, env, platform: this.platform });
    const processEnv = claudeProcessEnv(files, env, true, this.platform);
    if (servers === null || startsServersInItsOwnWay(processEnv, this.platform)) return null;
    return { files, servers, processEnv };
  }

  private async launch(
    opened: ClaudeOwnedServer,
    input: HandoverInput,
    target: McpLaunchTarget,
  ): Promise<McpLaunch> {
    const isShared = target === "shared";
    const folder = isShared ? claudeHome(input.env, this.platform) : input.folder;
    const read = await this.read(input, folder);
    const server = read?.servers.find(({ id }) => id === opened.id);
    if (
      read === null ||
      server === undefined ||
      server.hash !== opened.hash ||
      (!isShared && (server.unsupported !== null || server.projectDigest !== opened.projectDigest))
    ) {
      throw new ConflictError(
        `The settings of the MCP server "${opened.name}" changed. Start a new session to use it.`,
      );
    }
    const { files } = read;
    return {
      command: server.command,
      args: server.args,
      cwd: folder,
      env: this.serverEnv(server, files, input, isShared),
    };
  }

  /** What Claude Code gives a server it starts, but for what only Claude Code itself has. */
  private serverEnv(
    server: ClaudeOwnedServer,
    files: ClaudeConfigFiles,
    input: HandoverInput,
    isShared: boolean,
  ): Environment {
    const { platform } = this;
    const inherited = claudeProcessEnv(files, input.env, !isShared, platform);
    const folder = isShared ? null : input.folder;
    const own = Object.entries(server.writtenEnv).map(([name, value]) => [
      name,
      expandVariables(fillPlugin(value, server.plugin, folder), inherited, platform),
    ]);
    return mergeEnv(
      platform,
      inherited,
      {
        CLAUDECODE: "1",
        COREPACK_ENABLE_AUTO_PIN: "0",
        ...(platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
      },
      isShared
        ? {}
        : {
            CLAUDE_PROJECT_DIR: input.folder,
            CLAUDE_CODE_SESSION_ID: input.sessionId() ?? undefined,
          },
      pluginEnv(server.plugin),
      Object.fromEntries(own) as Environment,
    );
  }

  /** One for each program: another version may read plugins in another way. */
  private pluginsOf(input: HandoverInput): ClaudePluginServers {
    let plugins = this.plugins.get(input.command);
    if (plugins === undefined) {
      plugins = new ClaudePluginServers((folder) => this.listPlugins({ ...input, folder }));
      this.plugins.set(input.command, plugins);
    }
    return plugins;
  }

  private async listPlugins({ command, folder, env }: HandoverInput): Promise<string | null> {
    const child = this.deps.spawn({
      command,
      args: ["plugin", "list", "--json"],
      cwd: folder,
      env,
    });
    child.closeStdin();
    const timer = setTimeout(() => void child.terminate(0).catch(() => {}), PLUGIN_LIST_LIMIT_MS);
    try {
      let text = "";
      for await (const line of child.lines) {
        text += line + "\n";
        if (text.length > PLUGIN_LIST_MAX_LENGTH) return null;
      }
      return (await child.exited).code === 0 ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      await child.terminate(0).catch(() => undefined);
    }
  }
}

function pluginEnv(plugin: ClaudePluginServer | null): Environment {
  return plugin === null
    ? {}
    : { CLAUDE_PLUGIN_ROOT: plugin.root, CLAUDE_PLUGIN_DATA: plugin.data };
}

class SessionHandover implements McpHandover {
  readonly entries: McpHubSession["entries"];
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private readonly session: McpHubSession,
    private readonly servers: readonly ClaudeOwnedServer[],
    private readonly deps: Pick<ClaudeMcpHandoverDeps, "hub" | "logger" | "lookAfterMs">,
  ) {
    this.entries = session.entries;
  }

  watch(status: () => Promise<unknown>): void {
    if (this.servers.length > 0) this.lookLater(status, 0);
  }

  close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    return this.session.close();
  }

  private lookLater(status: () => Promise<unknown>, attempt: number): void {
    const delays = this.deps.lookAfterMs ?? LOOK_AFTER_MS;
    const delay = delays[attempt];
    if (delay === undefined || this.closed) return;
    this.timer = setTimeout(() => {
      this.look(status, attempt === delays.length - 1).then(
        (isDone) => {
          if (!isDone) this.lookLater(status, attempt + 1);
        },
        (error: unknown) => {
          this.deps.logger.debug("Claude Code did not say which MCP servers it runs", { error });
        },
      );
    }, delay);
    this.timer.unref();
  }

  private async look(status: () => Promise<unknown>, isLast: boolean): Promise<boolean> {
    const reported = readServerReport(await status());
    if (this.closed) return true;
    const isReplaced = ({ name }: ReportedServer) => Object.hasOwn(this.entries, name);
    if (reported.some((server) => isReplaced(server) && server.status === "failed")) {
      this.deps.hub.giveUp("Claude Code could not reach a server through Uriel");
      return true;
    }
    if (!isLast && reported.some((server) => server.status === "pending")) return false;
    this.session.report(
      this.servers
        .filter((server) => reported.some((entry) => isRunBy(server, entry)))
        .map(({ id }) => id),
    );
    return true;
  }
}

/** Whether Claude Code runs just what Uriel read, so that Uriel may start it in its place. */
function isRunBy(server: ClaudeOwnedServer, reported: ReportedServer): boolean {
  return (
    reported.name === server.name &&
    reported.scope === server.scope &&
    reported.status === "connected" &&
    reported.command === server.command &&
    JSON.stringify(reported.args) === JSON.stringify(server.args)
  );
}
