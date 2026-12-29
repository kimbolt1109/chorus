import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

import {
  ConflictError,
  looksLikeTailscaleHost,
  ValidationError,
  type Preferences,
} from "@chorus/core";

import { getLogger, type Logger } from "@/lib/logger.js";

import { createHttpServer, type HttpServerDeps, type HttpServerHandle } from "./httpServer.js";
import { isLoopbackAddress } from "./teamMcpRoute.js";

type RemoteAccessConfig = Preferences["remote"];

export interface BoundAddress {
  host: string;
  port: number;
}

export interface RemoteListenerDeps {
  /** Shared server deps; `teamBridge` is intentionally omitted so remote listeners always 404 `/mcp/team/`. */
  httpDeps: Omit<HttpServerDeps, "teamBridge">;
  /** Optional primary server address getter to detect port collisions before binding. */
  primaryAddress?: () => BoundAddress | null;
  logger?: Logger;
}

interface ActiveRemote {
  handle: HttpServerHandle;
  config: RemoteAccessConfig;
  bound: BoundAddress;
}

/** Manages the optional secondary remote-access HTTP/WS listener driven by `preferences.remote`. */
export class RemoteListenerManager {
  private readonly logger: Logger;
  private active: ActiveRemote | null = null;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: RemoteListenerDeps) {
    this.logger = deps.logger ?? getLogger("api.remoteListener");
  }

  address(): BoundAddress | null {
    return this.active === null ? null : { ...this.active.bound };
  }

  sync(target: RemoteAccessConfig): Promise<void> {
    return this.enqueue(() => this.apply(target));
  }

  close(): Promise<void> {
    this.closed = true;
    return this.enqueue(async () => {
      if (this.active !== null) {
        const current = this.active;
        this.active = null;
        await current.handle.close().catch((error: unknown) => {
          this.logger.warn("failed to close remote listener", { error });
        });
      }
    });
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async apply(target: RemoteAccessConfig): Promise<void> {
    if (this.closed) {
      if (target.enabled) throw new ConflictError("Server is shutting down");
      return;
    }

    const host = target.host.trim().replace(/^\[([^\]]+)\]$/, "$1");
    if (!target.enabled) {
      if (this.active !== null) {
        const previous = this.active;
        this.active = null;
        await previous.handle.close();
        this.logger.info("remote listener stopped", {
          host: previous.bound.host,
          port: previous.bound.port,
        });
      }
      return;
    }

    if (host.length === 0) {
      throw new ValidationError("Remote access host must not be empty");
    }
    if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
      throw new ValidationError(
        `Remote access port must be an integer between 1 and 65535, got ${target.port}`,
      );
    }

    const normalized: RemoteAccessConfig = { enabled: true, host, port: target.port };
    if (
      this.active !== null &&
      this.active.config.host === normalized.host &&
      this.active.config.port === normalized.port
    ) {
      return;
    }

    const primary = this.deps.primaryAddress?.() ?? null;
    if (primary !== null && conflictsWithPrimary(primary, normalized)) {
      throw new ConflictError(
        `Cannot enable remote access on ${host}:${target.port}: port is already used by the primary server`,
      );
    }

    const previous = this.active;
    const samePort = previous !== null && previous.config.port === normalized.port;

    if (samePort) {
      this.active = null;
      await previous.handle.close();
      try {
        this.active = await this.startListener(normalized);
      } catch (error) {
        // Best-effort rollback so the previous remote listener stays reachable if rebind fails.
        this.active = await this.startListener(previous.config).catch(() => null);
        throw error;
      }
      return;
    }

    const next = await this.startListener(normalized);
    this.active = next;
    if (previous !== null) {
      await previous.handle.close().catch((error: unknown) => {
        this.logger.warn("failed to close previous remote listener", { error });
      });
    }
  }

  private async startListener(config: RemoteAccessConfig): Promise<ActiveRemote> {
    const handle = createHttpServer({
      ...this.deps.httpDeps,
      teamBridge: undefined,
      logger: this.deps.httpDeps.logger ?? this.logger,
    });

    try {
      const bound = await listenServer(handle.server, config.host, config.port);
      handle.server.on("error", (error) => {
        this.logger.error("Remote HTTP server error", {
          host: bound.host,
          port: bound.port,
          error,
        });
      });
      this.logger.info("remote listener started", { host: bound.host, port: bound.port });
      return { handle, config, bound };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw new ConflictError(formatBindError(config.host, config.port, error));
    }
  }
}

export interface PairingUrlsInput {
  publicUrl: string;
  publicUrlExplicit?: boolean;
  primaryServer: Server | null;
  remoteAddress: BoundAddress | null;
  readNetworkInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
}

/** Builds clean `<origin>/pair` URLs without ever exposing the session token. */
export function buildPairingUrls(input: PairingUrlsInput): string[] {
  if (input.publicUrlExplicit === true) {
    return [`${trimTrailingSlashes(input.publicUrl)}/pair`];
  }

  if (input.remoteAddress !== null) {
    const { host, port } = input.remoteAddress;
    if (isWildcardHost(host)) {
      const urls = collectNetworkUrls(port, input.readNetworkInterfaces ?? networkInterfaces);
      if (urls.length > 0) return urls;
      return [`http://127.0.0.1:${port}/pair`];
    }
    return [`http://${formatUrlHost(host)}:${port}/pair`];
  }

  const primaryBase = getBridgeBaseUrl(input.primaryServer);
  if (primaryBase !== null) {
    return [`${primaryBase}/pair`];
  }

  return [`${trimTrailingSlashes(input.publicUrl)}/pair`];
}

/**
 * Where the CLIs on this computer reach Uriel's MCP routes. Null while unbound, and on an address of
 * its own: nothing listens on loopback then, and those routes take loopback callers only.
 */
export function getBridgeBaseUrl(server: Server | null): string | null {
  const bound = getBoundAddress(server);
  if (bound === null) return null;
  if (bound.host === "::1") return `http://[::1]:${bound.port}`;
  const hasLoopback = isWildcardHost(bound.host) || isLoopbackAddress(bound.host);
  return hasLoopback ? `http://127.0.0.1:${bound.port}` : null;
}

export function getBoundAddress(server: Server | null): BoundAddress | null {
  if (server === null || !server.listening) return null;
  const addr = server.address();
  if (addr === null || typeof addr === "string") return null;
  return { host: addr.address, port: addr.port };
}

function listenServer(server: Server, host: string, port: number): Promise<BoundAddress> {
  return new Promise<BoundAddress>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const addr = server.address() as AddressInfo | null;
      resolve({
        host: isWildcardHost(host) ? host : (addr?.address ?? host),
        port: addr?.port ?? port,
      });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port, exclusive: true });
  });
}

function conflictsWithPrimary(primary: BoundAddress, target: RemoteAccessConfig): boolean {
  if (primary.port !== target.port) return false;
  if (isWildcardHost(primary.host) || isWildcardHost(target.host)) return true;
  return primary.host.toLowerCase() === target.host.toLowerCase();
}

/** Every address of this computer a phone could reach, first the one that looks like Tailscale's. */
function collectNetworkUrls(
  port: number,
  readInterfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>,
): string[] {
  const addresses = new Set<string>();
  for (const entry of Object.values(readInterfaces()).flatMap((entries) => entries ?? [])) {
    const isIpv4 = entry.family === "IPv4" || (entry.family as unknown) === 4;
    if (!entry.internal && isIpv4) addresses.add(entry.address);
  }
  const ordered = [...addresses].sort(
    (a, b) => Number(looksLikeTailscaleHost(b)) - Number(looksLikeTailscaleHost(a)),
  );
  return ordered.map((address) => `http://${address}:${port}/pair`);
}

function isWildcardHost(host: string): boolean {
  return host === "0.0.0.0" || host === "::" || host === "[::]";
}

function formatUrlHost(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

function formatBindError(host: string, port: number, error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  if (code === "EADDRINUSE") {
    return `Cannot enable remote access on ${host}:${port}: address already in use`;
  }
  if (code === "EADDRNOTAVAIL" || code === "ENOTFOUND") {
    return `Cannot enable remote access on ${host}:${port}: host address is not available`;
  }
  if (code === "EACCES") {
    return `Cannot enable remote access on ${host}:${port}: permission denied`;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return `Cannot enable remote access on ${host}:${port}: ${detail}`;
}
