import type { IncomingMessage, ServerResponse } from "node:http";

import { AppError } from "@chorus/core";

import type { TokenSource } from "@/domain/auth/authPort.js";

export class PayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Request body exceeds maximum size of ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

export function parseRequestUrl(req: IncomingMessage): URL | null {
  const raw = req.url ?? "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  try {
    return new URL(raw, "http://localhost");
  } catch {
    return null;
  }
}

export function extractAuthToken(req: IncomingMessage, url: URL): string | null {
  const header = req.headers.authorization;
  if (typeof header === "string") {
    const match = /^bearer\s+(.+)$/i.exec(header.trim());
    if (match?.[1] !== undefined && match[1].trim().length > 0) {
      return match[1].trim();
    }
  }
  const queryToken = url.searchParams.get("token");
  if (queryToken !== null && queryToken.length > 0) return queryToken;
  return null;
}

/** Where a request comes from. A proxy on this computer hands on requests from anywhere. */
export function tokenSource(req: IncomingMessage): TokenSource {
  const peer = req.socket?.remoteAddress ?? "";
  const isLoopback = peer === "::1" || /^(::ffff:)?127\./.test(peer);
  const isHandedOn =
    req.headers["x-forwarded-for"] !== undefined || req.headers.forwarded !== undefined;
  return isLoopback && !isHandedOn ? "this-computer" : "network";
}

export function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLength = req.headers["content-length"];
  if (typeof contentLength === "string") {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return Promise.reject(new PayloadTooLargeError(maxBytes));
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });

    req.on("error", (error: Error) => fail(error));
    req.on("aborted", () => fail(new Error("Request aborted")));
  });
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  if (res.headersSent) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(payload.byteLength),
    ...extraHeaders,
  });
  res.end(payload);
}

export function httpStatusForError(error: unknown): number {
  if (!(error instanceof AppError)) return 500;
  switch (error.code) {
    case "validation":
      return 400;
    case "not_found":
      return 404;
    case "conflict":
      return 409;
    case "unsupported":
      return 422;
    case "provider":
      return 502;
    case "internal":
      return 500;
  }
}
