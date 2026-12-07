import { randomBytes } from "node:crypto";

import {
  ConflictError,
  NotFoundError,
  ProviderError,
  ValidationError,
  type LocalPreviewSession,
  type RpcParams,
  type RpcResult,
} from "@chorus/core";

import type {
  LocalServerScannerPort,
  PreviewProxyPort,
  PreviewProxyResponse,
  PreviewRequestInput,
  PreviewServicePort,
} from "./previewPort.js";

const MAX_SESSIONS = 16;
const PROXY_PREFIX = "/api/preview";
const GRANT_TTL_MS = 60_000;
/** The HttpOnly cookie that lets an iframe load its own relative assets on the main server. */
export const PREVIEW_COOKIE_NAME = "chorus_preview";
/**
 * The same cookie on the isolated preview listener. Cookies are host-scoped, not port-scoped, so
 * the two listeners need distinct names or one would accept the other's cookie.
 */
export const PREVIEW_ISOLATED_COOKIE_NAME = "chorus_preview_iso";
const CHORUS_PREVIEW_COOKIE_NAMES = [PREVIEW_COOKIE_NAME, PREVIEW_ISOLATED_COOKIE_NAME];
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const RAW_URL = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/;
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "x-frame-options",
  "set-cookie",
]);
const FRAME_ANCESTORS_CSP_HEADERS = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
]);

export interface PreviewServiceDeps {
  proxy: PreviewProxyPort;
  scanner: LocalServerScannerPort;
  clock: () => string;
  newId: () => string;
  /** Chorus's own listening port(s), so a preview can never proxy back into Chorus. */
  ownPort?: () => number | null;
  ownPorts?: () => ReadonlySet<number>;
  /** Dedicated loopback preview origin for cross-origin iframe isolation, when bound. */
  previewOrigin?: () => string | null;
  maxSessions?: number;
}

/**
 * The one URL shape the preview accepts: `http(s)://<loopback host>:<explicit port>`. The raw
 * authority is checked before URL normalisation, so `2130706433`, `0x7f000001`, `0.0.0.0`, LAN and
 * metadata addresses, credentials and Chorus's own port never reach the network.
 */
export function assertLoopbackUrl(
  rawUrl: string,
  ownPorts: number | null | ReadonlySet<number>,
): URL {
  const raw = rawUrl.trim();
  if (raw === "" || /\s/.test(raw) || raw.includes("\u0000")) {
    throw new ValidationError("Preview URL must be one absolute URL without spaces");
  }

  const match = RAW_URL.exec(raw);
  if (match === null) {
    throw new ValidationError("Preview URL must be an absolute http URL");
  }
  const protocol = (match[1] ?? "").toLowerCase();
  if (protocol !== "http" && protocol !== "https") {
    throw new ValidationError("Preview URL must use http or https");
  }

  const authority = match[2] ?? "";
  if (authority.includes("@")) {
    throw new ValidationError("Preview URL must not carry credentials");
  }
  const { host, port } = splitAuthority(authority);
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new ValidationError("Preview URL must point at 127.0.0.1, localhost or [::1]");
  }
  if (port === null || port === "") {
    throw new ValidationError("Preview URL must include an explicit port");
  }
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw new ValidationError("Preview URL must include a port between 1 and 65535");
  }
  if (isOwnPort(portNumber, ownPorts)) {
    throw new ValidationError("Preview URL must not point at Chorus itself");
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ValidationError("Preview URL must be an absolute http URL");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new ValidationError("Preview URL must point at 127.0.0.1, localhost or [::1]");
  }
  return parsed;
}

/** Drops framing blockers so the preview renders in Chorus's sandboxed iframe, and blocks MIME sniffing. */
export function normalizePreviewHeaders(headers: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (DROPPED_RESPONSE_HEADERS.has(key)) continue;
    if (FRAME_ANCESTORS_CSP_HEADERS.has(key)) {
      const kept = stripFrameAncestors(value);
      if (kept !== "") normalized[key] = kept;
      continue;
    }
    normalized[key] = value;
  }
  normalized["x-content-type-options"] = "nosniff";
  return normalized;
}

/** Removes Chorus's own preview cookie; a local dev server never sees it. */
export function stripChorusCookies(headers: Record<string, string>): Record<string, string> {
  const stripped: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "cookie") {
      stripped[name] = value;
      continue;
    }
    const kept = value
      .split(";")
      .map((part) => part.trim())
      .filter(
        (part) =>
          part !== "" && !CHORUS_PREVIEW_COOKIE_NAMES.some((name) => part.startsWith(`${name}=`)),
      );
    if (kept.length > 0) stripped[name] = kept.join("; ");
  }
  return stripped;
}

interface BootstrapGrant {
  sessionId: string;
  deviceId: string | null;
  expiresAtMs: number;
}

/** Sessions live in memory: a loopback target is reachable only while Chorus can reach it. */
export class PreviewService implements PreviewServicePort {
  private readonly sessions = new Map<string, LocalPreviewSession>();
  private readonly grants = new Map<string, BootstrapGrant>();
  private readonly maxSessions: number;

  constructor(private readonly deps: PreviewServiceDeps) {
    this.maxSessions = deps.maxSessions ?? MAX_SESSIONS;
  }

  async listLocalServers(): Promise<RpcResult<"preview.listLocalServers">> {
    return this.deps.scanner.scan();
  }

  open(params: RpcParams<"preview.open">, deviceId: string | null = null): LocalPreviewSession {
    const target = assertLoopbackUrl(params.url, this.resolveOwnPorts());
    if (this.sessions.size >= this.maxSessions) {
      throw new ConflictError(
        `Close a preview before opening more than ${this.maxSessions} at the same time`,
      );
    }
    const id = this.deps.newId();
    const createdAt = this.deps.clock();
    const previewOrigin = this.deps.previewOrigin?.() ?? null;
    let grant: string | undefined;
    if (previewOrigin !== null) {
      this.pruneGrants();
      grant = randomBytes(24).toString("base64url");
      const nowMs = Date.parse(createdAt);
      this.grants.set(grant, {
        sessionId: id,
        deviceId,
        expiresAtMs: (Number.isFinite(nowMs) ? nowMs : Date.now()) + GRANT_TTL_MS,
      });
    }
    const stored: LocalPreviewSession = {
      id,
      targetOrigin: target.origin,
      initialPath: `${target.pathname}${target.search}`,
      proxyBaseUrl: `${PROXY_PREFIX}/${encodeURIComponent(id)}`,
      ...(previewOrigin === null ? {} : { previewOrigin }),
      createdAt,
    };
    this.sessions.set(id, stored);
    return grant === undefined ? stored : { ...stored, grant };
  }

  close(params: RpcParams<"preview.close">): { ok: true } {
    if (!this.sessions.delete(params.sessionId)) {
      throw new NotFoundError("Preview session", params.sessionId);
    }
    for (const [grant, entry] of this.grants) {
      if (entry.sessionId === params.sessionId) this.grants.delete(grant);
    }
    return { ok: true };
  }

  getSession(sessionId: string): LocalPreviewSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  consumeGrant(sessionId: string, grant: string): { deviceId: string | null } | null {
    this.pruneGrants();
    const entry = this.grants.get(grant);
    if (entry === undefined) return null;
    if (entry.sessionId !== sessionId) return null;
    this.grants.delete(grant);
    const nowMs = Date.parse(this.deps.clock());
    const current = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (current > entry.expiresAtMs) return null;
    return { deviceId: entry.deviceId };
  }

  async proxy(sessionId: string, request: PreviewRequestInput): Promise<PreviewProxyResponse> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) throw new NotFoundError("Preview session", sessionId);

    const url = `${session.targetOrigin}${request.path}${request.search}`;
    const response = await this.deps.proxy.fetch({
      url,
      method: request.method,
      headers: stripChorusCookies(request.headers),
      ...(request.body !== undefined ? { body: request.body } : {}),
    });

    const headers = normalizePreviewHeaders(response.headers);
    const blocked = this.rewriteRedirect(session, url, response.status, headers);
    if (blocked !== null) throw blocked;
    return { status: response.status, headers, body: response.body };
  }

  /** Rewrites a `3xx` `Location` under the proxy prefix; refuses redirects leaving the session's target origin. */
  private rewriteRedirect(
    session: LocalPreviewSession,
    currentUrl: string,
    status: number,
    headers: Record<string, string>,
  ): ProviderError | null {
    const location = headers.location;
    if (status < 300 || status >= 400 || location === undefined) return null;

    let resolved: URL;
    try {
      resolved = new URL(location, currentUrl);
    } catch {
      return blockedRedirect();
    }
    if (resolved.origin !== session.targetOrigin && !this.isSameServerRedirect(session, resolved)) {
      return blockedRedirect();
    }
    headers.location = `${PROXY_PREFIX}/${encodeURIComponent(session.id)}${resolved.pathname}${resolved.search}`;
    return null;
  }

  /**
   * A dev server may redirect between loopback spellings of itself (`127.0.0.1:3000` to
   * `localhost:3000`). That is the same listener, so it is followed; a different port or a
   * Chorus port is not.
   */
  private isSameServerRedirect(session: LocalPreviewSession, resolved: URL): boolean {
    if (!LOOPBACK_HOSTS.has(resolved.hostname.toLowerCase())) return false;
    let target: URL;
    try {
      target = new URL(session.targetOrigin);
    } catch {
      return false;
    }
    if (resolved.protocol !== target.protocol) return false;
    const port = effectivePort(resolved);
    return port === effectivePort(target) && !isOwnPort(port, this.resolveOwnPorts());
  }

  private resolveOwnPorts(): ReadonlySet<number> {
    if (this.deps.ownPorts !== undefined) return this.deps.ownPorts();
    const single = this.deps.ownPort?.() ?? null;
    return single === null ? new Set() : new Set([single]);
  }

  private pruneGrants(): void {
    const nowMs = Date.parse(this.deps.clock());
    const current = Number.isFinite(nowMs) ? nowMs : Date.now();
    for (const [grant, entry] of this.grants) {
      if (current > entry.expiresAtMs) this.grants.delete(grant);
    }
  }
}

function effectivePort(url: URL): number {
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

function isOwnPort(port: number, ownPorts: number | null | ReadonlySet<number>): boolean {
  if (ownPorts === null) return false;
  return typeof ownPorts === "number" ? port === ownPorts : ownPorts.has(port);
}

function blockedRedirect(): ProviderError {
  return new ProviderError({
    class: "transport_error",
    message: "Preview blocked redirect to non-loopback host",
    retryable: false,
  });
}

function splitAuthority(authority: string): { host: string; port: string | null } {
  const bracketed = /^(\[[^\]]*\])(?::(.*))?$/.exec(authority);
  if (bracketed !== null) {
    return { host: bracketed[1] ?? "", port: bracketed[2] ?? null };
  }
  const index = authority.lastIndexOf(":");
  if (index <= 0) return { host: authority.toLowerCase(), port: null };
  return {
    host: authority.slice(0, index).toLowerCase(),
    port: authority.slice(index + 1),
  };
}

function stripFrameAncestors(csp: string): string {
  return csp
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive !== "" && !/^frame-ancestors\b/i.test(directive))
    .join("; ");
}
