import type { IncomingMessage, ServerResponse } from "node:http";

import { ValidationError } from "@chorus/core";
import { z } from "zod";

import type { AttachmentStorePort, Uploader } from "@/domain/attachments/attachmentPort.js";
import type { AuthServicePort, RpcCallerContext } from "@/domain/auth/authPort.js";

import {
  extractAuthToken,
  httpStatusForError,
  PayloadTooLargeError,
  readBody,
  sendJson,
  tokenSource,
} from "./httpCodec.js";
import { mayWrite } from "./rpcAccess.js";
import { toWireError } from "./rpcRouter.js";

const ATTACHMENTS_PREFIX = "/api/attachments/";
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The address of a thumbnail holds the caller's token, so an uploaded file opened as a page must not
 * run a script: a sandbox without permissions, and nothing loaded from anywhere.
 */
const ATTACHMENT_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
/** Pictures that hold no script. SVG is a document, so it is offered as a download like any file. */
const RASTER_IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

/** What one device without write access may have stored here in all. */
export const LIMITED_DEVICE_UPLOAD_BYTES = 200 * 1024 * 1024;

const JsonAttachmentSchema = z.object({
  name: z.string().min(1),
  mimeType: z.string().min(1),
  base64: z.string(),
});

export interface AttachmentRouteDeps {
  auth: AuthServicePort;
  attachments: AttachmentStorePort;
  maxAttachmentBytes: number;
}

export async function handleAttachmentRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: AttachmentRouteDeps,
): Promise<boolean> {
  const method = req.method ?? "GET";
  if (method === "POST" && url.pathname === "/api/attachments") {
    await handleUpload(req, res, url, deps);
    return true;
  }
  if (method === "GET" && url.pathname.startsWith(ATTACHMENTS_PREFIX)) {
    await handleDownload(req, res, url, deps);
    return true;
  }
  return false;
}

async function handleUpload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: AttachmentRouteDeps,
): Promise<void> {
  const caller = requireAuth(req, res, url, deps.auth);
  if (caller === null) return;

  const mediaType = parseMediaType(req.headers["content-type"]);
  try {
    if (mediaType === "application/json") {
      const maxJsonBytes = Math.ceil((deps.maxAttachmentBytes * 4) / 3) + 64 * 1024;
      const raw = await readBody(req, maxJsonBytes);
      const input = parseJsonAttachment(raw, deps.maxAttachmentBytes);
      const saved = await deps.attachments.save(input, uploaderOf(caller, deps));
      sendJson(res, 201, saved);
      return;
    }

    const raw = await readBody(req, deps.maxAttachmentBytes);
    const name = decodeFilenameHeader(req.headers["x-filename"]);
    const mimeType = mediaType.length > 0 ? mediaType : "application/octet-stream";
    const saved = await deps.attachments.save(
      { name, mimeType, bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) },
      uploaderOf(caller, deps),
    );
    sendJson(res, 201, saved);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(
        res,
        413,
        { error: { code: "validation", message: error.message } },
        { connection: "close" },
      );
      return;
    }
    sendJson(res, httpStatusForError(error), { error: toWireError(error) });
  }
}

async function handleDownload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: AttachmentRouteDeps,
): Promise<void> {
  if (requireAuth(req, res, url, deps.auth) === null) return;

  const rawId = url.pathname.slice(ATTACHMENTS_PREFIX.length);
  if (rawId.length === 0 || rawId.includes("/")) {
    sendJson(res, 404, { error: { code: "not_found", message: "Attachment not found" } });
    return;
  }

  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    sendJson(res, 404, { error: { code: "not_found", message: "Attachment not found" } });
    return;
  }

  const stored = await deps.attachments.read(id);
  if (stored === null) {
    sendJson(res, 404, { error: { code: "not_found", message: "Attachment not found" } });
    return;
  }

  res.writeHead(200, {
    "content-type": stored.mimeType,
    "content-length": String(stored.bytes.byteLength),
    "x-content-type-options": "nosniff",
    "content-security-policy": ATTACHMENT_POLICY,
    "content-disposition": contentDisposition(stored),
    "cache-control": "private, max-age=3600",
  });
  res.end(stored.bytes);
}

function requireAuth(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: AuthServicePort,
): RpcCallerContext | null {
  const token = extractAuthToken(req, url);
  const caller = token === null ? null : auth.authenticateToken(token, tokenSource(req));
  if (caller === null) {
    sendJson(res, 401, { error: { code: "unauthorized", message: "Unauthorized" } });
  }
  return caller;
}

function uploaderOf(caller: RpcCallerContext, deps: AttachmentRouteDeps): Uploader | undefined {
  if (caller.deviceId === null) return undefined;
  const maxTotalBytes = mayWrite(caller, deps) ? null : LIMITED_DEVICE_UPLOAD_BYTES;
  return { deviceId: caller.deviceId, maxTotalBytes };
}

function parseJsonAttachment(
  raw: Buffer,
  maxBytes: number,
): { name: string; mimeType: string; bytes: Uint8Array } {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new ValidationError("Invalid JSON body");
  }
  const parsed = JsonAttachmentSchema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("name, mimeType, and base64 are required");
  }
  const compact = parsed.data.base64.replace(/\s+/g, "");
  if (compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) {
    throw new ValidationError("base64 field is not valid base64");
  }
  const decoded = Buffer.from(compact, "base64");
  if (decoded.byteLength > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  return {
    name: parsed.data.name,
    mimeType: parseMediaType(parsed.data.mimeType) || "application/octet-stream",
    bytes: new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength),
  };
}

function parseMediaType(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? (header[0] ?? "") : (header ?? "");
  return (raw.split(";")[0] ?? "").trim().toLowerCase();
}

function decodeFilenameHeader(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? (header[0] ?? "") : (header ?? "");
  if (raw.trim().length === 0) return "attachment";
  try {
    return decodeURIComponent(raw.trim());
  } catch {
    return raw.trim();
  }
}

/** A header holds only Latin letters, so any other name travels percent-encoded (RFC 6266). */
function contentDisposition(stored: { name: string; mimeType: string }): string {
  const shown = RASTER_IMAGE.test(stored.mimeType) ? "inline" : "attachment";
  const plain = stored.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // Through UTF-8 and back: a name cut in the middle of an emoji cannot be percent-encoded.
  const encoded = encodeURIComponent(Buffer.from(stored.name).toString()).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${shown}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
