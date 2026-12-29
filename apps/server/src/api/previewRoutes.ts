import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { AppError } from "@chorus/core";

import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import {
  PREVIEW_COOKIE_NAME,
  PREVIEW_ISOLATED_COOKIE_NAME,
} from "@/domain/preview/previewService.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import {
  extractAuthToken,
  httpStatusForError,
  PayloadTooLargeError,
  readBody,
  sendJson,
  tokenSource,
} from "./httpCodec.js";
import { WRITE_REFUSAL } from "./rpcAccess.js";
import { toWireError } from "./rpcRouter.js";

const PROXY_ROUTE = /^\/api\/preview\/([^/]+)(\/.*)?$/;
const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024;
/** The cookie lives for one working day; a reload after that needs the token again. */
const COOKIE_MAX_AGE_SECONDS = 8 * 60 * 60;
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "pragma",
  "user-agent",
  "x-requested-with",
];

/**
 * Which listener serves the request. Cookies are host-scoped, so the main server and the isolated
 * listener on another loopback port share one cookie jar; each audience therefore has its own
 * cookie name and only accepts cookies minted for itself.
 */
export type PreviewAudience = "main" | "isolated";

const AUDIENCES: Record<PreviewAudience, { cookieName: string; tag: string }> = {
  main: { cookieName: PREVIEW_COOKIE_NAME, tag: "main" },
  isolated: { cookieName: PREVIEW_ISOLATED_COOKIE_NAME, tag: "iso" },
};

/**
 * A document served by the main listener must never get Chorus's origin: this policy (no
 * allow-same-origin, no top navigation) gives it an opaque origin even when opened top-level.
 */
export const MAIN_PREVIEW_SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-modals";

export interface PreviewRouteDeps {
  auth: AuthServicePort;
  preview: PreviewServicePort;
  audience: PreviewAudience;
  logger?: Logger;
  maxBodyBytes?: number;
}

/**
 * Proxies `/api/preview/:sessionId/*` to the loopback server opened for that session. Auth comes
 * from a Bearer token, `?token=`, or the HttpOnly cookie the first authenticated load sets, so an
 * iframe's relative `<script src="/app.js">` and `<link href="/style.css">` load without a token.
 * A paired device also needs write access, on every request: the proxy forwards every method.
 */
export async function handlePreviewRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: PreviewRouteDeps,
): Promise<boolean> {
  const match = PROXY_ROUTE.exec(url.pathname);
  if (match === null) return false;

  let sessionId: string;
  try {
    sessionId = decodeURIComponent(match[1] ?? "");
  } catch {
    sendJson(res, 400, { error: { code: "validation", message: "Malformed preview session id" } });
    return true;
  }
  const path = match[2] === undefined || match[2] === "" ? "/" : match[2];
  const logger = deps.logger ?? getLogger("api.previewRoutes");

  // Single-use cross-origin bootstrap grant: exchanges ?grant= for a scoped HttpOnly cookie and
  // redirects to the clean preview URL without credentials in the address bar or upstream query.
  if (req.method === "GET" && path === "/_auth") {
    const grant = url.searchParams.get("grant") ?? "";
    const session = deps.preview.getSession(sessionId);
    const consumed = grant === "" ? null : deps.preview.consumeGrant(sessionId, grant);
    if (session === null || consumed === null || !deps.auth.isDeviceActive(consumed.deviceId)) {
      sendJson(res, 401, { error: { code: "unauthorized", message: "Unauthorized" } });
      return true;
    }
    const cookieValue = previewCookieValue(
      deps.auth.sessionToken,
      sessionId,
      consumed.deviceId,
      deps.audience,
    );
    const initialPath = session.initialPath.startsWith("/")
      ? session.initialPath
      : `/${session.initialPath}`;
    res.writeHead(302, {
      location: `${session.proxyBaseUrl}${initialPath}`,
      "set-cookie": previewCookie(sessionId, cookieValue, deps.audience),
      "cache-control": "no-store",
    });
    res.end();
    return true;
  }

  const token = extractAuthToken(req, url);
  const caller = token !== null ? deps.auth.authenticateToken(token, tokenSource(req)) : null;
  const viewer = caller ?? previewCookieHolder(req, deps.auth, sessionId, deps.audience);

  if (viewer === null) {
    sendJson(res, 401, { error: { code: "unauthorized", message: "Unauthorized" } });
    return true;
  }
  // Read now, not when the preview was opened: write access can be taken away since.
  if (!deps.auth.getDevicePermissions(viewer.deviceId).filesystemWrite) {
    sendJson(res, 403, { error: { code: "forbidden", message: WRITE_REFUSAL } });
    return true;
  }

  const method = req.method ?? "GET";
  try {
    const body =
      method === "GET" || method === "HEAD"
        ? undefined
        : await readBody(req, deps.maxBodyBytes ?? MAX_PROXY_BODY_BYTES);
    const proxied = await deps.preview.proxy(sessionId, {
      method,
      path,
      search: caller !== null ? stripTokenFromSearch(url.search, token) : url.search,
      headers: upstreamHeaders(req),
      ...(body !== undefined ? { body } : {}),
    });
    sendProxied(
      res,
      proxied,
      method === "HEAD",
      {
        ...(caller !== null
          ? {
              "set-cookie": previewCookie(
                sessionId,
                previewCookieValue(
                  deps.auth.sessionToken,
                  sessionId,
                  caller.deviceId,
                  deps.audience,
                ),
                deps.audience,
              ),
            }
          : {}),
      },
      deps.audience,
    );
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(res, 413, { error: { code: "validation", message: error.message } });
      return true;
    }
    if (!(error instanceof AppError)) {
      logger.error("preview request failed", { sessionId, error });
    }
    sendJson(res, httpStatusForError(error), { error: toWireError(error) });
  }
  return true;
}

/**
 * Signed preview cookie value bound to `(sessionId, deviceId, audience, exp)` so cookies cannot
 * cross preview sessions or listeners and revoked paired devices lose access immediately.
 */
export function previewCookieValue(
  sessionToken: string,
  sessionId: string,
  deviceId: string | null,
  audience: PreviewAudience,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const payload = Buffer.from(
    JSON.stringify({
      s: sessionId,
      d: deviceId ?? "host",
      a: AUDIENCES[audience].tag,
      e: nowSec + COOKIE_MAX_AGE_SECONDS,
    }),
    "utf8",
  ).toString("base64url");
  const sig = signCookiePayload(sessionToken, payload, audience);
  return `${payload}.${sig}`;
}

function signCookiePayload(
  sessionToken: string,
  payload: string,
  audience: PreviewAudience,
): string {
  return createHmac("sha256", sessionToken)
    .update(`${AUDIENCES[audience].cookieName}:${payload}`)
    .digest("base64url");
}

function previewCookie(sessionId: string, value: string, audience: PreviewAudience): string {
  return [
    `${AUDIENCES[audience].cookieName}=${value}`,
    `Path=/api/preview/${encodeURIComponent(sessionId)}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
  ].join("; ");
}

/** Whose valid cookie the request carries; a null deviceId is this computer. */
function previewCookieHolder(
  req: IncomingMessage,
  auth: AuthServicePort,
  sessionId: string,
  audience: PreviewAudience,
): { deviceId: string | null } | null {
  const header = req.headers.cookie;
  if (typeof header !== "string") return null;
  const nowSec = Math.floor(Date.now() / 1000);
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    if (part.slice(0, separator).trim() !== AUDIENCES[audience].cookieName) continue;
    const raw = part.slice(separator + 1).trim();
    const holder = verifySignedPreviewCookie(raw, auth, sessionId, nowSec, audience);
    if (holder !== null) return holder;
  }
  return null;
}

function verifySignedPreviewCookie(
  raw: string,
  auth: AuthServicePort,
  sessionId: string,
  nowSec: number,
  audience: PreviewAudience,
): { deviceId: string | null } | null {
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expectedSig = signCookiePayload(auth.sessionToken, payload, audience);
  if (!constantTimeEqual(sig, expectedSig)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.s !== sessionId) return null;
  if (record.a !== AUDIENCES[audience].tag) return null;
  if (typeof record.e !== "number" || nowSec >= record.e) return null;
  if (typeof record.d !== "string" || record.d === "") return null;
  const deviceId = record.d === "host" ? null : record.d;
  return auth.isDeviceActive(deviceId) ? { deviceId } : null;
}

/**
 * Removes only the `token=<this request's Chorus token>` pair from the raw query string, leaving
 * every other byte as the page sent it. A query `token` that did not authenticate the request
 * belongs to the previewed app (Jupyter, magic links) and is forwarded untouched.
 */
function stripTokenFromSearch(search: string, authenticatedToken: string | null): string {
  if (authenticatedToken === null || search === "") return search;
  const kept = search
    .slice(1)
    .split("&")
    .filter((pair) => {
      const separator = pair.indexOf("=");
      if (separator === -1 || pair.slice(0, separator) !== "token") return true;
      return decodeQueryValue(pair.slice(separator + 1)) !== authenticatedToken;
    });
  const rest = kept.join("&");
  return rest === "" ? "" : `?${rest}`;
}

function decodeQueryValue(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

/** An allow-list: Chorus credentials and its cookies never reach the local dev server. */
function upstreamHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = { "accept-encoding": "identity" };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === "string" && value !== "") headers[name] = value;
  }
  return headers;
}

function sendProxied(
  res: ServerResponse,
  proxied: {
    status: number;
    headers: Record<string, string>;
    body: Buffer;
  },
  headOnly: boolean,
  extraHeaders: Record<string, string>,
  audience: PreviewAudience,
): void {
  const bodyless = headOnly || proxied.status === 204 || proxied.status === 304;
  res.writeHead(proxied.status, {
    ...proxied.headers,
    ...(audience === "main"
      ? {
          "content-security-policy": [
            proxied.headers["content-security-policy"],
            MAIN_PREVIEW_SANDBOX_CSP,
          ]
            .filter((policy): policy is string => policy !== undefined && policy !== "")
            .join(", "),
        }
      : {}),
    ...(proxied.headers["content-type"] === undefined
      ? { "content-type": "application/octet-stream" }
      : {}),
    ...(bodyless ? {} : { "content-length": String(proxied.body.byteLength) }),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(bodyless ? undefined : proxied.body);
}

/**
 * Dedicated loopback-only HTTP server serving ONLY `/api/preview/:id/*` (no SPA, no WS, no pairing,
 * no attachments, no webhooks) so sandboxed preview iframes on loopback run on a separate origin
 * isolated from Chorus's session tokens and localStorage.
 */
export function createPreviewHttpServer(deps: PreviewRouteDeps): {
  server: Server;
  /** Binds the listener; a no-op while it is already bound or binding. */
  listen(port: number, host: string): void;
  /** Stops the listener, waiting for a bind still in flight so it cannot outlive shutdown. */
  close(): Promise<void>;
} {
  const logger = deps.logger ?? getLogger("api.previewServer");
  const server = createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    let url: URL;
    try {
      url = new URL(rawUrl, "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { error: { code: "validation", message: "Malformed request URL" } });
      return;
    }
    void handlePreviewRequest(req, res, url, deps)
      .then((handled) => {
        if (!handled && !res.headersSent) {
          sendJson(res, 404, { error: { code: "not_found", message: "Not found" } });
        }
      })
      .catch((error: unknown) => {
        logger.error("preview server request failed", { path: url.pathname, error });
        if (!res.headersSent) {
          sendJson(res, 500, { error: { code: "internal", message: "Internal server error" } });
        }
      });
  });

  let binding = false;
  const stopListening = (): Promise<void> =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });

  return {
    server,
    listen(port, host): void {
      if (server.listening || binding) return;
      binding = true;
      const settled = (): void => {
        binding = false;
      };
      server.once("listening", settled);
      server.once("error", settled);
      server.listen(port, host);
    },
    close(): Promise<void> {
      if (server.listening) return stopListening();
      if (!binding) return Promise.resolve();
      return new Promise((resolve) => {
        server.once("listening", () => void stopListening().then(resolve));
        server.once("error", () => resolve());
      });
    },
  };
}
