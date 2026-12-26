import { dirname } from "node:path";

import { ProviderError, type ProviderProfile } from "@chorus/core";
import { z } from "zod";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { codexFailure, redactText } from "./codexFailure.js";
import { configurationKey } from "./codexFolders.js";
import {
  canDisableMcpServer,
  CodexProcess,
  DISCOVERY_TIMEOUT_MS,
  duringStartup,
  startupAborted,
} from "./codexProcess.js";

const configResponse = z.object({ config: z.object({ mcp_servers: z.unknown().optional() }) });

async function configuredMcpNames(appServer: CodexProcess, cwd: string): Promise<string[]> {
  const response = configResponse.safeParse(
    await appServer.peer.request(
      "config/read",
      { includeLayers: false, cwd },
      { timeoutMs: DISCOVERY_TIMEOUT_MS },
    ),
  );
  if (!response.success) throw new Error("Malformed Codex configuration response");
  const table = response.data.config.mcp_servers;
  if (table == null) return [];
  if (typeof table !== "object" || Array.isArray(table))
    throw new Error("Malformed Codex MCP table");
  return Object.keys(table).sort();
}

/** One app-server that is asked for the names, and how many starting sessions wait for them. */
interface Lookup {
  names: Promise<readonly string[]>;
  waiting: number;
  stop: AbortController;
}

/** The MCP servers a lean session has to turn off by name, read once per configuration. */
export class LeanMcpServers {
  private readonly namesByConfiguration = new Map<string, readonly string[]>();
  private readonly lookups = new Map<string, Lookup>();

  constructor(
    private readonly profile: ProviderProfile,
    private readonly deps: AdapterDeps,
  ) {}

  invalidateAll(): void {
    this.namesByConfiguration.clear();
  }

  async refresh(appServer: CodexProcess, cwd: string): Promise<string[]> {
    const names = await configuredMcpNames(appServer, cwd);
    this.namesByConfiguration.set(configurationKey(this.deps.env, cwd), names);
    return this.warnUnsupportedNames(names);
  }

  /** A team starts its workers together, so they share one lookup until the last has gone. */
  async forSession(binary: string, cwd: string, signal?: AbortSignal): Promise<readonly string[]> {
    const key = configurationKey(this.deps.env, cwd);
    const cached = this.namesByConfiguration.get(key);
    if (cached !== undefined) return cached;
    const lookup = this.lookups.get(key) ?? this.startLookup(key, binary, cwd);
    lookup.waiting += 1;
    try {
      return await duringStartup(signal, () => lookup.names);
    } finally {
      lookup.waiting -= 1;
      if (lookup.waiting === 0) {
        this.lookups.delete(key);
        lookup.stop.abort();
        await lookup.names.catch(() => undefined);
      }
    }
  }

  private startLookup(key: string, binary: string, cwd: string): Lookup {
    const stop = new AbortController();
    const names = this.readNames(binary, cwd, stop.signal).then((found) => {
      this.namesByConfiguration.set(key, found);
      this.warnUnsupportedNames(found);
      return found;
    });
    const lookup = { names, waiting: 0, stop };
    this.lookups.set(key, lookup);
    return lookup;
  }

  private async readNames(binary: string, cwd: string, signal: AbortSignal): Promise<string[]> {
    let appServer: CodexProcess | undefined;
    try {
      return await duringStartup(signal, async () => {
        appServer = new CodexProcess(binary, dirname(binary), this.profile, this.deps, {
          lean: true,
        });
        await appServer.initialize();
        return configuredMcpNames(appServer, cwd);
      });
    } catch (error) {
      if (signal.aborted) throw startupAborted();
      const { message } = codexFailure(error);
      // Codex says on stderr why it did not start, for example over a feature it does not know.
      await this.close(appServer);
      this.deps.logger.warn("Codex did not give its MCP server names", {
        reason: appServer?.transportFailure(message).message ?? message,
      });
      throw new ProviderError({
        class: "provider_error",
        message: "Codex could not read user MCP server names for lean mode",
        retryable: true,
      });
    } finally {
      await this.close(appServer);
    }
  }

  private async close(appServer: CodexProcess | undefined): Promise<void> {
    await appServer?.close().catch(() => {
      this.deps.logger.debug("Codex discovery process shutdown failed");
    });
  }

  private warnUnsupportedNames(names: readonly string[]): string[] {
    const warnings: string[] = [];
    for (const name of names) {
      if (canDisableMcpServer(name)) continue;
      this.deps.logger.warn("Codex lean mode cannot disable this MCP server", {
        server: redactText(name),
      });
      warnings.push(`Codex lean mode cannot disable MCP server ${JSON.stringify(name)}.`);
    }
    return warnings;
  }
}
