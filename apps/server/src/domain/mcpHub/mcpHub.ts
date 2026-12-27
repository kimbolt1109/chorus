import { DEFAULT_MCP_SERVER_MODE, type McpServerMode, type McpServerView } from "@chorus/core";

import type { Logger } from "@/lib/logger.js";

import { McpEndpoint } from "./mcpEndpoint.js";
import type {
  McpEndpointPort,
  McpHubEntry,
  McpHubPort,
  McpHubRoutePort,
  McpHubSession,
  McpHubSettings,
  McpServerListPort,
  McpServerRecord,
  McpServerRecords,
  OwnedMcpServer,
  StartMcpChild,
} from "./mcpHubPorts.js";
import type { McpServerCopy } from "./mcpServerCopy.js";
import { McpServerLearner } from "./mcpServerLearner.js";
import { McpServerLink } from "./mcpServerLink.js";

export interface McpHubDeps {
  records: McpServerRecords;
  start: StartMcpChild;
  settings(): McpHubSettings;
  /** `http://127.0.0.1:<port>` of this server, or null while it does not listen. */
  baseUrl(): string | null;
  newToken(): string;
  logger: Logger;
  /** Test seam: shortens the pause between two signs of life of a silent call. */
  signOfLifeMs?: number;
}

export const MCP_HUB_PREFIX = "/mcp/hub/";

interface SharedServer {
  link: McpServerLink;
  sessions: number;
}

/**
 * Stands in for the owner's stdio MCP servers in the sessions of a CLI. It answers what is known of
 * a server from a saved copy, and starts the server at the first call that needs it (ADR 041).
 */
export class McpHub implements McpHubPort, McpHubRoutePort, McpServerListPort {
  private readonly sessions = new Map<string, HubSession>();
  private readonly shared = new Map<string, SharedServer>();
  private readonly stopping = new Set<Promise<void>>();
  private readonly learner: McpServerLearner;
  private givenUp = false;
  private closed = false;

  constructor(private readonly deps: McpHubDeps) {
    this.learner = new McpServerLearner({
      records: deps.records,
      createLink: (server, folder) => this.createLink(server, "session", folder, null),
      logger: deps.logger,
    });
  }

  isOn(): boolean {
    return !this.givenUp && !this.closed && this.deps.settings().enabled;
  }

  async openSession(
    servers: readonly OwnedMcpServer[],
    folder: string,
  ): Promise<McpHubSession | null> {
    const baseUrl = this.deps.baseUrl();
    if (!this.isOn() || baseUrl === null) return null;

    const { modes } = this.deps.settings();
    const token = this.deps.newToken();
    const session = new HubSession(servers, {
      forget: () => this.sessions.delete(token),
      learn: (server) => {
        if (modes[server.id] !== "direct") this.learner.learn(server, folder);
      },
      stopLearning: () => this.learner.stop(servers),
    });
    for (const server of servers) {
      const record = server.unsupported === null ? await this.deps.records.read(server.id) : null;
      if (record === null || record.copy === null || record.hash !== server.hash) continue;
      const mode = effectiveMode(server, record, modes);
      if (mode === "direct") continue;
      const url = `${baseUrl}${MCP_HUB_PREFIX}${token}/${encodeURIComponent(server.name)}`;
      const { link, release } =
        mode === "shared"
          ? this.acquireShared(server, record.copy)
          : this.acquirePrivate(server, folder, record.copy);
      session.add(server, { ...server.entryOptions, type: "http", url }, link, release);
    }
    this.sessions.set(token, session);
    return session;
  }

  giveUp(reason: string): void {
    if (this.givenUp) return;
    this.givenUp = true;
    this.deps.logger.warn("Claude Code starts all MCP servers itself from now on", { reason });
  }

  endpoint(token: string, server: string): McpEndpointPort | null {
    return this.sessions.get(token)?.endpoints.get(server) ?? null;
  }

  async list(): Promise<McpServerView[]> {
    const { modes } = this.deps.settings();
    const records = await this.deps.records.list();
    return records
      .map((record) => ({
        id: record.id,
        name: record.name,
        scope: record.scope,
        project: record.project,
        mode: effectiveMode(record, record, modes),
        canShare: record.canShare,
        directReason: record.asks ?? record.unsupported,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.learner.close();
    await Promise.all([...this.sessions.values()].map((session) => session.close()));
    await Promise.all(this.stopping);
  }

  private acquirePrivate(server: OwnedMcpServer, folder: string, copy: McpServerCopy) {
    const link = this.createLink(server, "session", folder, copy);
    return { link, release: () => this.stopLink(link) };
  }

  private acquireShared(server: OwnedMcpServer, copy: McpServerCopy) {
    const key = `${server.id}\n${server.hash}\n${server.shareKey}`;
    let entry = this.shared.get(key);
    if (entry === undefined) {
      entry = { link: this.createLink(server, "shared", null, copy), sessions: 0 };
      this.shared.set(key, entry);
    }
    const used = entry;
    used.sessions += 1;
    const release = async (): Promise<void> => {
      used.sessions -= 1;
      if (used.sessions > 0) return;
      this.shared.delete(key);
      await this.stopLink(used.link);
    };
    return { link: used.link, release };
  }

  private createLink(
    server: OwnedMcpServer,
    target: "session" | "shared",
    folder: string | null,
    copy: McpServerCopy | null,
  ): McpServerLink {
    return new McpServerLink({
      name: server.name,
      launch: () => server.launch(target),
      start: this.deps.start,
      folder,
      copy,
      keepCallsAlive: server.mayKeepCallsAlive,
      onCopy: (fresh) => this.learner.keep(server, fresh, copy),
      onAsked: (method) => this.learner.keepAsked(server, askedReason(method)),
      logger: this.deps.logger,
      signOfLifeMs: this.deps.signOfLifeMs,
    });
  }

  private stopLink(link: McpServerLink): Promise<void> {
    const stopped = link.stop().catch((error: unknown) => {
      this.deps.logger.warn("an MCP server could not be ended", { error });
    });
    this.stopping.add(stopped);
    return stopped.finally(() => this.stopping.delete(stopped));
  }
}

interface HubSessionHooks {
  forget(): void;
  learn(server: OwnedMcpServer): void;
  stopLearning(): Promise<void>;
}

class HubSession implements McpHubSession {
  readonly entries: Record<string, McpHubEntry> = {};
  readonly endpoints = new Map<string, McpEndpoint>();
  private readonly releases: (() => Promise<void>)[] = [];
  private closing: Promise<void> | null = null;

  constructor(
    private readonly servers: readonly OwnedMcpServer[],
    private readonly hooks: HubSessionHooks,
  ) {}

  add(
    server: OwnedMcpServer,
    entry: McpHubEntry,
    link: McpServerLink,
    release: () => Promise<void>,
  ): void {
    this.entries[server.name] = entry;
    this.endpoints.set(server.name, new McpEndpoint(link));
    this.releases.push(release);
  }

  report(ids: readonly string[]): void {
    if (this.closing !== null) return;
    for (const server of this.servers) {
      if (ids.includes(server.id) && !this.endpoints.has(server.name)) this.hooks.learn(server);
    }
  }

  close(): Promise<void> {
    this.closing ??= this.end();
    return this.closing;
  }

  private async end(): Promise<void> {
    this.hooks.forget();
    for (const endpoint of this.endpoints.values()) endpoint.close();
    this.endpoints.clear();
    await Promise.all([this.hooks.stopLearning(), ...this.releases.map((release) => release())]);
  }
}

/** What a session gets: the owner's choice, as far as the server allows it. */
function effectiveMode(
  server: Pick<OwnedMcpServer, "id" | "canShare">,
  record: Pick<McpServerRecord, "asks" | "unsupported">,
  modes: Readonly<Record<string, McpServerMode>>,
): McpServerMode {
  if (record.asks !== null || record.unsupported !== null) return "direct";
  const chosen = modes[server.id] ?? DEFAULT_MCP_SERVER_MODE;
  return chosen === "shared" && !server.canShare ? "private" : chosen;
}

const ASKED: Readonly<Record<string, string>> = {
  "roots/list": "It asks Claude Code for the project folder.",
  "sampling/createMessage": "It asks Claude Code to run a model.",
  "elicitation/create": "It asks you questions through Claude Code.",
};

function askedReason(method: string): string {
  return ASKED[method] ?? "It asks Claude Code for something only Claude Code can answer.";
}
