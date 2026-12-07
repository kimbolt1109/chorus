import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { AppError } from "@chorus/core";

import type { AuthServicePort } from "@/domain/auth/authPort.js";
import type { PreviewServicePort } from "@/domain/preview/previewPort.js";
import { PREVIEW_COOKIE_NAME } from "@/domain/preview/previewService.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import {
  extractAuthToken,
  httpStatusForError,
  PayloadTooLargeError,
  readBody,
  sendJson,
} from "./httpCodec.js";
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

export interface PreviewRouteDeps {
  auth: AuthServicePort;
  preview: PreviewServicePort;
  logger?: Logger;
  maxBodyBytes?: number;
}

/**
 * Proxies `/api/preview/:sessionId/*` to the loopback server opened for that session. Auth comes
 * from a Bearer token, `?token=`, or the HttpOnly cookie the first authenticated load sets, so an
 * iframe's relative `<script src="/app.js">` and `<link href="/style.css">` load without a token.
 */
export async function handlePreviewRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: PreviewRouteDeps,
): Promise<boolean> {
  const match = PROXY_ROUTE.exec(url.pathname);
  if (match === null) return false;

  const sessionId = decodeURIComponent(match[1] ?? "");
  const path = match[2] === undefined || match[2] === "" ? "/" : match[2];
  const logger = deps.logger ?? getLogger("api.previewRoutes");
  const token = extractAuthToken(req, url);
  const cookieValue = previewCookieValue(deps.auth.sessionToken);
  const authorizedByToken = token !== null && deps.auth.verifyToken(token);

  if (!authorizedByToken && !hasPreviewCookie(req, cookieValue)) {
    sendJson(res, 401, { error: { code: "unauthorized", message: "Unauthorized" } });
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
      search: url.search,
      headers: upstreamHeaders(req),
      ...(body !== undefined ? { body } : {}),
    });
    sendProxied(res, proxied, method === "HEAD", {
      ...(authorizedByToken ? { "set-cookie": previewCookie(sessionId, cookieValue) } : {}),
    });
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

/** The value of the preview cookie: an HMAC only the session token can produce. */
export function previewCookieValue(sessionToken: string): string {
  return createHmac("sha256", sessionToken).update(PREVIEW_COOKIE_NAME).digest("base64url");
}

function previewCookie(sessionId: string, value: string): string {
  return [
    `${PREVIEW_COOKIE_NAME}=${value}`,
    `Path=/api/preview/${encodeURIComponent(sessionId)}`,
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
  ].join("; ");
}

function hasPreviewCookie(req: IncomingMessage, expected: string): boolean {
  const header = req.headers.cookie;
  if (typeof header !== "string") return false;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    if (part.slice(0, separator).trim() !== PREVIEW_COOKIE_NAME) continue;
    return constantTimeEqual(part.slice(separator + 1).trim(), expected);
  }
  return false;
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
): void {
  const bodyless = headOnly || proxied.status === 204 || proxied.status === 304;
  res.writeHead(proxied.status, {
    ...proxied.headers,
    ...(proxied.headers["content-type"] === undefined
      ? { "content-type": "application/octet-stream" }
      : {}),
    ...(bodyless ? {} : { "content-length": String(proxied.body.byteLength) }),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(bodyless ? undefined : proxied.body);
}
